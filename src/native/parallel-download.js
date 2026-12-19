// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('node:fs');
const { promisify } = require('node:util');
const open = promisify(fs.open);
const close = promisify(fs.close);
const fstat = promisify(fs.fstat);
const lstat = promisify(fs.lstat);
const truncate = promisify(fs.ftruncate);
const write = promisify(fs.write);
const { pipeline } = require('node:stream/promises');
const { createAbortController, abortError, throwIfAborted } = require('./request-signal');

const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_MIN_PARALLEL_BYTES = 3 * 1024 * 1024; // 3 MiB
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_GLOBAL_MAX_CHUNKS = 8;
const DEFAULT_MAX_RETRIES = 2;

function createSemaphore(maxPermits = DEFAULT_GLOBAL_MAX_CHUNKS) {
  const limit = Math.max(1, Math.min(DEFAULT_GLOBAL_MAX_CHUNKS, Math.floor(maxPermits) || DEFAULT_GLOBAL_MAX_CHUNKS));
  let active = 0;
  const queue = [];

  const release = () => {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < limit) {
      const next = queue.shift();
      if (next.cancelled) continue;
      active += 1;
      next.grant();
      return;
    }
  };

  const acquire = (signal) => {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (active < limit) {
      active += 1;
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        release();
      });
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        cancelled: false,
        grant: () => {
          if (signal) signal.removeEventListener('abort', onAbort);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            release();
          });
        },
      };
      const onAbort = () => {
        waiter.cancelled = true;
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        reject(abortError(signal));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
  };

  return {
    acquire,
    getActive: () => active,
    getLimit: () => limit,
  };
}

const sharedDownloadSemaphore = createSemaphore(DEFAULT_GLOBAL_MAX_CHUNKS);

function parseContentRangeTotal(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || total <= end) return null;
  return { start, end, total };
}

const NON_RETRYABLE_CODES = new Set([
  'EIO', 'EFBIG', 'EDQUOT', 'EROFS', 'EEXIST', 'ENOSPC', 'EACCES', 'ENOTDIR', 'EMFILE', 'EBUSY', 'EPERM',
  'SECURITY_BLOCKED', 'LOCAL_MEDIA_TOOL_ERROR', 'ERR_CANCELED', 'ERR_WEB_MEDIA_ADDRESS',
]);

function isNonRetryableError(error, signal, cancelToken) {
  if (signal?.aborted || cancelToken?.reason) return true;
  if (!error) return false;
  if (NON_RETRYABLE_CODES.has(error.code)) return true;
  return false;
}

function collectCandidatePlayInfos(playInfo) {
  const base = { ...playInfo };
  const list = [base];
  const seen = new Set([base.url]);
  if (Array.isArray(playInfo?.variants)) {
    for (const v of playInfo.variants) {
      if (!v?.url || seen.has(v.url)) continue;
      // Only fail over across CDN mirrors of the exact same rendition (never cross quality tiers).
      if ((v.codec || '') !== (base.codec || '')) continue;
      if ((v.contentKey || null) !== (base.contentKey || null)) continue;
      if ((v.spadeA || null) !== (base.spadeA || null) || (v.source || base.source) !== base.source) continue;
      if (v.vid && v.vid !== base.vid) continue;
      if ((Number(v.width) || 0) !== (Number(base.width) || 0)) continue;
      if ((Number(v.height) || 0) !== (Number(base.height) || 0)) continue;
      if ((v.quality || '') !== (base.quality || '')) continue;
      seen.add(v.url);
      list.push({ ...base, ...v, variants: undefined });
    }
  }
  return list;
}

function createCdnLinePicker() {
  const rates = new Map(); // hostname -> { ewmaBps, fails, cooldownUntil }

  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };

  const order = (candidates) => {
    if (candidates.length <= 1) return candidates;
    const now = Date.now();
    return [...candidates].sort((a, b) => {
      const sa = rates.get(hostOf(a.url));
      const sb = rates.get(hostOf(b.url));
      const coolA = sa && sa.cooldownUntil > now ? 1 : 0;
      const coolB = sb && sb.cooldownUntil > now ? 1 : 0;
      if (coolA !== coolB) return coolA - coolB;
      const bpsA = sa?.ewmaBps || 0;
      const bpsB = sb?.ewmaBps || 0;
      if (bpsA !== bpsB) return bpsB - bpsA;
      return 0;
    });
  };

  const noteRate = (url, bytes, elapsedMs) => {
    const host = hostOf(url);
    if (!host || bytes <= 0 || elapsedMs <= 0) return;
    const bps = (bytes * 1000) / Math.max(1, elapsedMs);
    const prev = rates.get(host);
    rates.set(host, {
      ewmaBps: prev?.ewmaBps ? prev.ewmaBps * 0.65 + bps * 0.35 : bps,
      fails: 0,
      cooldownUntil: 0,
    });
  };

  const noteFail = (url) => {
    const host = hostOf(url);
    if (!host) return;
    const prev = rates.get(host) || { ewmaBps: 0, fails: 0, cooldownUntil: 0 };
    const fails = prev.fails + 1;
    rates.set(host, {
      ewmaBps: prev.ewmaBps * 0.5,
      fails,
      cooldownUntil: Date.now() + Math.min(60000, 10000 * fails),
    });
  };

  return { order, noteRate, noteFail };
}

const sharedCdnPicker = createCdnLinePicker();

async function streamToBuffer(stream, expectedBytes, signal, onDelta) {
  const chunks = [];
  let size = 0;
  const onAbort = () => { try { stream.destroy(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throw abortError(signal);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) throw abortError(signal);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (expectedBytes > 0 && size > expectedBytes) {
        throw incompleteRange();
      }
      chunks.push(buf);
      if (onDelta) onDelta(buf.length);
    }
    if (expectedBytes > 0 && size !== expectedBytes) {
      throw incompleteRange();
    }
    return Buffer.concat(chunks, size);
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function incompleteRange() {
  return Object.assign(new Error('视频下载不完整，请重试'), { code: 'MEDIA_TRANSFER_ERROR', mediaRetryable: true });
}

async function writeAt(fd, buffer, start) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await write(fd, buffer, offset, buffer.length - offset, start + offset);
    if (!bytesWritten) throw Object.assign(new Error('视频下载不完整，请重试'), { code: 'EIO' });
    offset += bytesWritten;
  }
}

// Open the reserved input before the first network wait. Never truncate a replacement.
async function openInput(tmpPath, checkInput) {
  const flags = fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0);
  let expected;
  try { expected = await lstat(tmpPath, { bigint: true }); }
  catch (error) {
    if (error.code !== 'ENOENT' || checkInput) throw error;
    return open(tmpPath, flags | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  }
  const changed = () => Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code: 'EEXIST' });
  if (!expected.isFile()) throw changed();
  const fd = await open(tmpPath, flags);
  try {
    const current = await fstat(fd, { bigint: true });
    if (!current.isFile() || current.dev !== expected.dev || current.ino !== expected.ino || current.birthtimeNs !== expected.birthtimeNs) throw changed();
    if (checkInput) {
      await checkInput();
      const verified = await lstat(tmpPath, { bigint: true });
      if (verified.dev !== current.dev || verified.ino !== current.ino || !verified.isFile()) throw changed();
    }
    await truncate(fd, 0);
    return fd;
  } catch (error) {
    await close(fd);
    throw error;
  }
}

/**
 * Download a media URL into `tmpPath` using concurrent HTTP Range chunks when supported,
 * seamlessly falling back to single-stream download for small files or non-Range servers.
 */
async function downloadMediaToFile({
  playInfo,
  tmpPath,
  checkInput,
  requestMedia,
  cancelToken,
  signal: externalSignal,
  onProgress,
  onWriter,
  chunkSize = DEFAULT_CHUNK_SIZE,
  minParallelBytes = DEFAULT_MIN_PARALLEL_BYTES,
  concurrency = DEFAULT_CONCURRENCY,
  maxRetries = DEFAULT_MAX_RETRIES,
  cdnPicker = sharedCdnPicker,
  semaphore = sharedDownloadSemaphore,
}) {
  chunkSize = Math.min(4 * 1024 * 1024, Math.max(16 * 1024, Math.floor(chunkSize) || DEFAULT_CHUNK_SIZE));
  concurrency = Math.max(1, Math.min(DEFAULT_GLOBAL_MAX_CHUNKS, Math.floor(concurrency) || 1));
  maxRetries = Math.min(DEFAULT_MAX_RETRIES, Math.max(0, Math.floor(maxRetries) || 0));
  const controller = createAbortController();
  const { signal } = controller;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  let unsubscribeCancel = null;
  if (cancelToken && typeof cancelToken.subscribe === 'function') {
    unsubscribeCancel = () => { try { cancelToken.unsubscribe(onExternalAbort); } catch (_) {} };
    cancelToken.subscribe(onExternalAbort);
  }
  const checkCancelled = () => {
    cancelToken?.throwIfRequested?.();
    throwIfAborted(signal);
  };

  let receivedBytes = 0;
  let totalBytes = 0;
  let lastProgressAt = 0;
  const emitProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 150) return;
    lastProgressAt = now;
    onProgress({ receivedBytes, totalBytes });
  };

  const candidates = cdnPicker.order(collectCandidatePlayInfos(playInfo));
  const probeSize = Math.max(256 * 1024, Math.min(chunkSize, 1024 * 1024));

  let fd, releaseProbe, probeRes;
  try {
    checkCancelled();
    fd = await openInput(tmpPath, checkInput);
    releaseProbe = await semaphore.acquire(signal);
    // Probe byte 0..(probeSize-1) to detect Range support & total length while already pulling the first block.
    let probeInfo = candidates[0];
    let probeStarted = Date.now();
    for (let i = 0; i < candidates.length; i += 1) {
      checkCancelled();
      probeInfo = candidates[i];
      probeStarted = Date.now();
      try {
        probeRes = await requestMedia(probeInfo, {
          cancelToken,
          signal,
          headers: { Range: `bytes=0-${probeSize - 1}` },
        });
        break;
      } catch (error) {
        if (isNonRetryableError(error, signal, cancelToken)) throw error;
        cdnPicker.noteFail(probeInfo.url);
        if (i === candidates.length - 1) throw error;
      }
    }

    checkCancelled();
    const rangeInfo = probeRes.status === 206 ? parseContentRangeTotal(probeRes.headers?.['content-range']) : null;

    // Only an ignored Range request can be treated as a full response.
    if (probeRes.status != null && probeRes.status !== 200 && (!rangeInfo || rangeInfo.start !== 0 || rangeInfo.end >= probeSize)) {
      throw incompleteRange();
    }
    if (!rangeInfo) {
      totalBytes = Number(probeRes.headers?.['content-length']) || 0;
      const writer = fs.createWriteStream(tmpPath, { fd, autoClose: true });
      fd = null; // pipeline now owns the file descriptor until close
      if (onWriter) onWriter(writer);
      probeRes.data.on('data', (chunk) => {
        receivedBytes += chunk.length;
        emitProgress(receivedBytes === totalBytes);
      });
      await pipeline(probeRes.data, writer, { signal });
      checkCancelled();
      emitProgress(true);
      cdnPicker.noteRate(probeInfo.url, receivedBytes, Date.now() - probeStarted);
      return { receivedBytes, totalBytes: totalBytes || receivedBytes, parallel: false };
    }

    totalBytes = rangeInfo.total;
    const firstChunkLen = rangeInfo.end - rangeInfo.start + 1;
    const firstBuf = await streamToBuffer(probeRes.data, firstChunkLen, signal, (delta) => {
      receivedBytes += delta;
      emitProgress(false);
    });
    cdnPicker.noteRate(probeInfo.url, firstBuf.length, Date.now() - probeStarted);
    checkCancelled();

    // Fast path: entire file already arrived in the first probe chunk!
    if (firstBuf.length >= totalBytes) {
      await writeAt(fd, firstBuf, 0);
      emitProgress(true);
      return { receivedBytes: totalBytes, totalBytes, parallel: false };
    }

    releaseProbe();
    releaseProbe = null;
    await writeAt(fd, firstBuf, 0);
    const workerCount = totalBytes < minParallelBytes ? 1
      : Math.min(concurrency, Math.ceil((totalBytes - firstBuf.length) / chunkSize));
    let firstError = null;
    let cursor = firstBuf.length;

    const fetchAndWriteChunk = async (job) => {
      let lastErr = null;
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        checkCancelled();
        const ordered = cdnPicker.order(candidates);
        const chosen = ordered[0] || probeInfo;
        let chunkDelta = 0;
        const releasePermit = await semaphore.acquire(signal);
        const started = Date.now();
        try {
          checkCancelled();
          const res = await requestMedia(chosen, {
            cancelToken,
            signal,
            headers: { Range: `bytes=${job.start}-${job.end}` },
          });
          const range = parseContentRangeTotal(res.headers?.['content-range']);
          if (res.status !== 206 || range?.start !== job.start || range.end !== job.end || range.total !== totalBytes) {
            res.data?.destroy?.();
            throw incompleteRange();
          }
          const buf = await streamToBuffer(res.data, job.length, signal, (delta) => {
            chunkDelta += delta;
            receivedBytes += delta;
            emitProgress(false);
          });
          checkCancelled();
          await writeAt(fd, buf, job.start);
          cdnPicker.noteRate(chosen.url, buf.length, Date.now() - started);
          return;
        } catch (error) {
          if (chunkDelta > 0) {
            receivedBytes = Math.max(0, receivedBytes - chunkDelta);
          }
          if (isNonRetryableError(error, signal, cancelToken)) throw error;
          cdnPicker.noteFail(chosen.url);
          lastErr = error;
        } finally {
          if (releasePermit) releasePermit();
        }
      }
      throw lastErr;
    };

    const workers = Array.from({ length: workerCount }, async () => {
      try {
        while (!firstError) {
          checkCancelled();
          const start = cursor;
          if (start >= totalBytes) break;
          const end = Math.min(totalBytes - 1, start + chunkSize - 1);
          cursor = end + 1;
          await fetchAndWriteChunk({ start, end, length: end - start + 1 });
        }
      } catch (error) {
        if (!firstError) {
          firstError = error;
          controller.abort();
        }
        throw error;
      }
    });
    // Always wait for every worker to settle after abort before closing the file handle (prevents EBADF).
    await Promise.allSettled(workers);
    if (firstError) throw firstError;

    checkCancelled();
    emitProgress(true);
    return { receivedBytes, totalBytes, parallel: workerCount > 1 };
  } finally {
    probeRes?.data?.destroy?.();
    releaseProbe?.();
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (unsubscribeCancel) unsubscribeCancel();
    controller.abort();
    if (fd != null) await close(fd);
  }
}

module.exports = {
  DEFAULT_CHUNK_SIZE,
  DEFAULT_MIN_PARALLEL_BYTES,
  DEFAULT_CONCURRENCY,
  DEFAULT_GLOBAL_MAX_CHUNKS,
  parseContentRangeTotal,
  createCdnLinePicker,
  createSemaphore,
  sharedDownloadSemaphore,
  downloadMediaToFile,
};
