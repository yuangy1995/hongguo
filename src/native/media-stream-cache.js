const { Readable } = require('node:stream');
const { createSemaphore } = require('./parallel-download');
const { withAbort, throwIfAborted } = require('./request-signal');

const DEFAULT_BLOCK_SIZE = 512 * 1024; // 512 KB
const DEFAULT_MAX_BYTES = 96 * 1024 * 1024; // 96 MB
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_WARM_BLOCKS = 2;
const DEFAULT_RACE_TIMEOUT_MS = 4000;

function parseContentRange(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || total <= 0 || end >= total)) return null;
  return { start, end, total };
}

function parseByteRange(rangeHeader, totalSize) {
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) return null;
  if (!rangeHeader) return { start: 0, end: totalSize - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { invalid: true };
  let start;
  let end;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true };
  }
  return { start, end, partial: true };
}

function createMediaStreamCache({
  blockSize = DEFAULT_BLOCK_SIZE,
  maxBytes = DEFAULT_MAX_BYTES,
  maxConcurrency = DEFAULT_CONCURRENCY,
  warmBlocks = DEFAULT_WARM_BLOCKS,
  raceTimeoutMs = DEFAULT_RACE_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const safeBlockSize = Math.max(16 * 1024, Number(blockSize) || DEFAULT_BLOCK_SIZE);
  const safeMaxBytes = Math.max(safeBlockSize * 2, Number(maxBytes) || DEFAULT_MAX_BYTES);
  const safeConcurrency = Math.max(1, Math.min(4, Math.floor(maxConcurrency) || DEFAULT_CONCURRENCY));
  const slots = createSemaphore(safeConcurrency);

  // Map<`${streamKey}:${blockIndex}`, { buffer: Buffer, streamKey: string, size: number, at: number }>
  const blocks = new Map();
  // Map<`${streamKey}:${blockIndex}`, { controller, users, promise }>
  const inflight = new Map();
  // Map<streamKey, { totalSize: number, contentType: string, acceptRanges: boolean, at: number }>
  const metaCache = new Map();
  // Map<host, { ok: number, fail: number, avgMs: number, lastMs: number, lastAt: number }>
  const lineStats = new Map();

  let totalBytes = 0;
  let hits = 0;
  let misses = 0;

  function blockKey(streamKey, index) {
    return `${streamKey}:${index}`;
  }

  function recordLineStat(url, ok, elapsedMs) {
    let host = 'unknown';
    try { host = new URL(url).host || 'unknown'; } catch (_) {}
    const prev = lineStats.get(host) || { host, ok: 0, fail: 0, avgMs: 0, lastMs: 0, lastAt: 0 };
    if (ok) {
      prev.ok += 1;
      prev.avgMs = prev.ok === 1 ? elapsedMs : Math.round(prev.avgMs * 0.7 + elapsedMs * 0.3);
      prev.lastMs = elapsedMs;
    } else {
      prev.fail += 1;
    }
    prev.lastAt = now();
    lineStats.set(host, prev);
    if (lineStats.size > 128) lineStats.delete(lineStats.keys().next().value);
  }

  function evictIfNeeded() {
    while (totalBytes > safeMaxBytes && blocks.size > 0) {
      const oldestKey = blocks.keys().next().value;
      const entry = blocks.get(oldestKey);
      blocks.delete(oldestKey);
      if (entry) totalBytes -= entry.size;
    }
  }

  function putBlock(streamKey, index, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return;
    const key = blockKey(streamKey, index);
    const prev = blocks.get(key);
    if (prev) {
      totalBytes -= prev.size;
      blocks.delete(key);
    }
    blocks.set(key, { buffer, streamKey, size: buffer.length, at: now() });
    totalBytes += buffer.length;
    evictIfNeeded();
  }

  function getBlock(streamKey, index) {
    const key = blockKey(streamKey, index);
    const entry = blocks.get(key);
    if (!entry) return null;
    // Refresh LRU order
    blocks.delete(key);
    entry.at = now();
    blocks.set(key, entry);
    hits += 1;
    return entry.buffer;
  }

  async function readStreamToBuffer(stream, maxLength) {
    if (Buffer.isBuffer(stream)) return stream;
    const chunks = [];
    let length = 0;
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += buf.length;
      if (maxLength && length > maxLength) {
        stream.destroy?.();
        throw new Error('分块响应超过预期大小');
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, length);
  }

  async function fetchBlock(streamKey, index, totalSize, fetchRange, signal) {
    throwIfAborted(signal);
    const cached = getBlock(streamKey, index);
    if (cached) return cached;
    const key = blockKey(streamKey, index);
    let job = inflight.get(key);
    if (!job || job.controller.signal.aborted) {
      misses += 1;
      const controller = new AbortController();
      job = { streamKey, controller, users: 0 };
      const start = index * safeBlockSize;
      const end = Math.min(totalSize - 1, start + safeBlockSize - 1);
      job.promise = (async () => {
        const release = await slots.acquire(controller.signal);
        try {
          throwIfAborted(controller.signal);
          const startedAt = now();
          const res = await fetchRange({ start, end, signal: controller.signal });
          const range = parseContentRange(res?.headers?.['content-range']);
          if (res?.status !== 206 || range?.start !== start || range.end !== end || range.total !== totalSize) {
            res?.data?.destroy?.();
            throw new Error('分块响应范围不匹配');
          }
          const expected = end - start + 1;
          const buffer = await readStreamToBuffer(res.data, expected);
          throwIfAborted(controller.signal);
          if (buffer.length !== expected) throw new Error('分块长度不匹配');
          putBlock(streamKey, index, buffer);
          if (res.url) recordLineStat(res.url, true, Math.max(1, now() - startedAt));
          return buffer;
        } finally { release(); }
      })().finally(() => { if (inflight.get(key) === job) inflight.delete(key); });
      inflight.set(key, job);
    }
    // A seek can abort the first reader while a second reader still needs this block.
    job.users++;
    try { return await withAbort(job.promise, signal); }
    finally {
      if (--job.users === 0 && inflight.get(key) === job) job.controller.abort();
    }
  }

  async function probe(streamKey, fetchRange, signal, reuseFullResponse) {
    throwIfAborted(signal);
    const cached = metaCache.get(streamKey);
    if (cached && now() - cached.at < 10 * 60 * 1000) return cached;
    if (cached) invalidate(streamKey);
    const release = await slots.acquire(signal);
    try {
      throwIfAborted(signal);
      const startedAt = now();
      const res = await fetchRange({ start: 0, end: safeBlockSize - 1, signal });
      if (!res) return null;
      if (res.status === 200 && reuseFullResponse) { reuseFullResponse(res); return null; }
      const parsed = parseContentRange(res.headers?.['content-range']);
      if (res.status !== 206 || !parsed?.total || parsed.start !== 0 || parsed.end !== Math.min(parsed.total, safeBlockSize) - 1) {
        res.data?.destroy?.();
        return null;
      }
      const buffer = await readStreamToBuffer(res.data, parsed.end + 1);
      throwIfAborted(signal);
      if (buffer.length !== parsed.end + 1) return null;
      putBlock(streamKey, 0, buffer);
      if (res.url) recordLineStat(res.url, true, Math.max(1, now() - startedAt));
      const meta = { totalSize: parsed.total, contentType: String(res.headers?.['content-type'] || 'video/mp4'),
        acceptRanges: true, at: now() };
      metaCache.set(streamKey, meta);
      if (metaCache.size > 256) invalidate(metaCache.keys().next().value);
      return meta;
    } finally { release(); }
  }

  function createRangeStream({ streamKey, totalSize, start, end, fetchRange, signal }) {
    const firstBlock = Math.floor(start / safeBlockSize);
    const lastBlock = Math.floor(end / safeBlockSize);
    let nextReadBlock = firstBlock;
    let aborted = false;
    const controller = new AbortController();

    const onAbort = () => {
      aborted = true;
      controller.abort();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const prefetched = new Map();
    const schedulePrefetch = (fromBlock) => {
      for (let offset = 0; offset < safeConcurrency; offset++) {
        const idx = fromBlock + offset;
        if (idx > lastBlock || prefetched.has(idx)) continue;
        const p = fetchBlock(streamKey, idx, totalSize, fetchRange, controller.signal);
        // Prevent unhandled rejection before consumer awaits this block
        p.catch(() => {});
        prefetched.set(idx, p);
      }
    };

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      prefetched.clear();
    };

    const readable = new Readable({
      highWaterMark: safeBlockSize,
      async read() {
        if (aborted || nextReadBlock > lastBlock) {
          cleanup();
          this.push(null);
          return;
        }
        try {
          schedulePrefetch(nextReadBlock);
          const idx = nextReadBlock++;
          const blockBuf = await prefetched.get(idx);
          prefetched.delete(idx);
          if (aborted) {
            cleanup();
            this.push(null);
            return;
          }
          const blockStartByte = idx * safeBlockSize;
          const sliceStart = Math.max(0, start - blockStartByte);
          const sliceEnd = Math.min(blockBuf.length, end - blockStartByte + 1);
          this.push(blockBuf.subarray(sliceStart, sliceEnd));
          if (nextReadBlock > lastBlock) {
            cleanup();
            this.push(null);
          } else {
            schedulePrefetch(nextReadBlock);
          }
        } catch (error) {
          cleanup();
          this.destroy(error);
        }
      },
      destroy(err, cb) {
        aborted = true;
        controller.abort();
        cleanup();
        cb(err);
      },
    });

    return readable;
  }

  async function warmAhead({ streamKey, fetchRange, startByte = 0, blockCount = warmBlocks, signal }) {
    try {
      const meta = await probe(streamKey, fetchRange, signal);
      if (!meta) return { warmed: 0, totalSize: 0 };
      const startBlock = Math.floor(Math.max(0, startByte) / safeBlockSize);
      const maxBlock = Math.floor((meta.totalSize - 1) / safeBlockSize);
      const endBlock = Math.min(maxBlock, startBlock + Math.min(safeConcurrency, Math.max(1, blockCount)) - 1);
      const tasks = [];
      for (let idx = startBlock; idx <= endBlock; idx++) {
        tasks.push(fetchBlock(streamKey, idx, meta.totalSize, fetchRange, signal).catch(() => null));
      }
      const results = await Promise.all(tasks);
      return {
        warmed: results.filter(Boolean).length,
        totalSize: meta.totalSize,
      };
    } catch (_) {
      return { warmed: 0, totalSize: 0 };
    }
  }

  async function raceCandidates(candidates, probeCandidate, { maxParallel = 3, timeoutMs = raceTimeoutMs, signal } = {}) {
    const list = (Array.isArray(candidates) ? candidates : []).filter(item => item && item.url);
    if (list.length === 0) throw new Error('没有可用的播放线路');
    if (list.length === 1) {
      const startedAt = now();
      const result = await probeCandidate(list[0], signal);
      recordLineStat(list[0].url, true, Math.max(1, now() - startedAt));
      return { candidate: list[0], result, elapsedMs: Math.max(1, now() - startedAt) };
    }

    const pool = list.slice(0, Math.max(1, Math.min(4, maxParallel)));
    const controllers = pool.map(() => new AbortController());
    const abortAll = (exceptIndex = -1) => {
      controllers.forEach((ctrl, idx) => {
        if (idx !== exceptIndex) ctrl.abort();
      });
    };
    const onParentAbort = () => abortAll(-1);
    if (signal) {
      if (signal.aborted) {
        abortAll(-1);
        throw new Error('线路竞速已取消');
      }
      signal.addEventListener('abort', onParentAbort, { once: true });
    }

    let timer;
    try {
      const racePromise = new Promise((resolve, reject) => {
        let settled = false;
        let failures = 0;
        let lastError = null;
        pool.forEach((candidate, idx) => {
          const startedAt = now();
          Promise.resolve()
            .then(() => probeCandidate(candidate, signal ? AbortSignal.any([signal, controllers[idx].signal]) : controllers[idx].signal))
            .then((result) => {
              if (settled || controllers[idx].signal.aborted) {
                result?.data?.destroy?.();
                throw new Error('线路竞速已取消');
              }
              const elapsedMs = Math.max(1, now() - startedAt);
              recordLineStat(candidate.url, true, elapsedMs);
              if (!settled) {
                settled = true;
                abortAll(idx);
                resolve({ candidate, result, elapsedMs });
              }
            })
            .catch((error) => {
              if (!controllers[idx].signal.aborted) {
                recordLineStat(candidate.url, false, Math.max(1, now() - startedAt));
              }
              failures += 1;
              lastError = error;
              if (!settled && failures >= pool.length) {
                settled = true;
                reject(lastError || new Error('所有线路竞速失败'));
              }
            });
        });
      });

      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          abortAll(-1);
          reject(new Error('线路竞速超时'));
        }, Math.max(500, timeoutMs));
      });

      return await Promise.race([racePromise, timeoutPromise]);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }

  function invalidate(streamKey) {
    metaCache.delete(streamKey);
    for (const job of inflight.values()) if (job.streamKey === streamKey) job.controller.abort();
    for (const [key, entry] of blocks.entries()) {
      if (entry.streamKey === streamKey) {
        totalBytes -= entry.size;
        blocks.delete(key);
      }
    }
  }

  function clear() {
    for (const job of inflight.values()) job.controller.abort();
    inflight.clear();
    blocks.clear();
    metaCache.clear();
    totalBytes = 0;
  }

  function getStats() {
    return {
      blockSize: safeBlockSize,
      maxBytes: safeMaxBytes,
      cachedBytes: totalBytes,
      cachedBlocks: blocks.size,
      inflightBlocks: inflight.size,
      hits,
      misses,
      lines: Array.from(lineStats.values()).sort((a, b) => (a.avgMs || 99999) - (b.avgMs || 99999)),
    };
  }

  return {
    probe,
    fetchBlock,
    createRangeStream,
    warmAhead,
    raceCandidates,
    invalidate,
    clear,
    getStats,
  };
}

module.exports = {
  DEFAULT_BLOCK_SIZE,
  DEFAULT_MAX_BYTES,
  DEFAULT_CONCURRENCY,
  parseContentRange,
  parseByteRange,
  createMediaStreamCache,
};
