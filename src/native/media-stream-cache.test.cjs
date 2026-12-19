const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const {
  parseContentRange,
  parseByteRange,
  createMediaStreamCache,
} = require('./media-stream-cache.js');

function makePayload(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = i % 251;
  return buf;
}

function makeMockFetcher(payload, { url = 'https://cdn-a.example.com/video.mp4', onFetch } = {}) {
  return async ({ start, end }) => {
    onFetch?.(start, end);
    const slice = payload.subarray(start, Math.min(payload.length, end + 1));
    return {
      status: 206,
      url,
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes ${start}-${start + slice.length - 1}/${payload.length}`,
        'accept-ranges': 'bytes',
      },
      data: Readable.from([slice]),
    };
  };
}

test('parseContentRange and parseByteRange handle valid and invalid headers', () => {
  assert.deepEqual(parseContentRange('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
  assert.equal(parseContentRange('invalid'), null);
  assert.deepEqual(parseByteRange('bytes=100-199', 1000), { start: 100, end: 199, partial: true });
  assert.deepEqual(parseByteRange('bytes=-100', 1000), { start: 900, end: 999, partial: true });
  assert.deepEqual(parseByteRange('bytes=1500-', 1000), { invalid: true });
});

test('block cache serves concurrent Range stream and reuses cached blocks', async () => {
  const payload = makePayload(128 * 1024);
  let fetchCount = 0;
  const fetcher = makeMockFetcher(payload, { onFetch: () => { fetchCount += 1; } });
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 256 * 1024, maxConcurrency: 2 });

  const meta = await cache.probe('ep1', fetcher);
  assert.equal(meta.totalSize, payload.length);
  assert.equal(fetchCount, 1); // Block 0 cached during probe

  const readRange = async (start, end) => {
    const stream = cache.createRangeStream({
      streamKey: 'ep1',
      totalSize: payload.length,
      start,
      end,
      fetchRange: fetcher,
    });
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
  };

  const full = await readRange(0, payload.length - 1);
  assert.equal(Buffer.compare(full, payload), 0);
  assert.equal(fetchCount, 4); // 4 blocks total, block 0 reused

  // Reading a sub-range across block boundaries should be 100% cache hit
  const sub = await readRange(10000, 70000);
  assert.equal(Buffer.compare(sub, payload.subarray(10000, 70001)), 0);
  assert.equal(fetchCount, 4);
  assert.ok(cache.getStats().hits >= 3);
});

test('LRU eviction respects maxBytes cap', async () => {
  const payload = makePayload(128 * 1024);
  const fetcher = makeMockFetcher(payload);
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 64 * 1024 });

  await cache.warmAhead({ streamKey: 'ep2', fetchRange: fetcher, blockCount: 4 });
  assert.ok(cache.getStats().cachedBytes <= 64 * 1024);
  assert.equal(cache.getStats().cachedBlocks, 2);
});

test('raceCandidates picks fastest healthy line and aborts slower losers', async () => {
  const cache = createMediaStreamCache({ raceTimeoutMs: 2000 });
  let slowAborted = false;

  const candidates = [
    { url: 'https://slow.example.com/v.mp4', label: 'slow' },
    { url: 'https://fast.example.com/v.mp4', label: 'fast' },
  ];

  const winner = await cache.raceCandidates(candidates, (cand, signal) => new Promise((resolve, reject) => {
    if (cand.label === 'fast') {
      setTimeout(() => resolve({ ok: true, label: 'fast' }), 15);
    } else {
      const timer = setTimeout(() => resolve({ ok: true, label: 'slow' }), 300);
      signal.addEventListener('abort', () => {
        slowAborted = true;
        clearTimeout(timer);
        reject(new Error('aborted'));
      }, { once: true });
    }
  }));

  assert.equal(winner.candidate.label, 'fast');
  assert.equal(slowAborted, true);
  assert.ok(cache.getStats().lines.some(l => l.host === 'fast.example.com' && l.ok === 1));
});

test('a full response can be reused, but a false or misaligned range cannot enter the cache', async () => {
  const cache = createMediaStreamCache();
  const response = { status: 200, data: Readable.from(['body']) };
  let fallback;
  assert.equal(await cache.probe('plain', async () => response, undefined, res => { fallback = res; }), null);
  assert.equal(fallback, response);
  assert.equal(response.data.destroyed, false);
  response.data.destroy();
  const wrong = () => ({ status: 206, headers: { 'content-range': 'bytes 1-4/5' }, data: Readable.from(['oops']) });
  assert.equal(await cache.probe('wrong', wrong), null);
  await assert.rejects(cache.fetchBlock('wrong', 0, 4, wrong), /范围/);
  assert.equal(cache.getStats().cachedBytes, 0);
});

test('seeking one reader leaves another reader of the same block connected', async () => {
  const cache = createMediaStreamCache({ maxConcurrency: 1 });
  const a = new AbortController();
  const b = new AbortController();
  let calls = 0, finish;
  const fetcher = ({ signal }) => new Promise(resolve => {
    calls++;
    finish = () => {
      assert.equal(signal.aborted, false);
      resolve({ status: 206, headers: { 'content-range': 'bytes 0-3/4' }, data: Readable.from(['body']) });
    };
  });
  const first = cache.fetchBlock('shared', 0, 4, fetcher, a.signal);
  const second = cache.fetchBlock('shared', 0, 4, fetcher, b.signal);
  a.abort();
  await assert.rejects(first, { code: 'ERR_CANCELED' });
  finish();
  assert.equal((await second).toString(), 'body');
  assert.equal(calls, 1);
  assert.equal(cache.getStats().inflightBlocks, 0);
});
