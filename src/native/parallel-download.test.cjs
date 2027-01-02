const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const {
  downloadMediaToFile,
  createCdnLinePicker,
  createSemaphore,
  parseContentRangeTotal,
} = require('./parallel-download');

function makeTempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-pdl-'));
  return { dir, file: path.join(dir, name) };
}

test('parseContentRangeTotal validates range headers', () => {
  assert.deepEqual(parseContentRangeTotal('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
  assert.equal(parseContentRangeTotal('bytes 0-1023/*'), null);
  assert.equal(parseContentRangeTotal('invalid'), null);
});

test('downloadMediaToFile downloads chunks in parallel and matches bytes exactly', async () => {
  const payload = crypto.randomBytes(900 * 1024); // 900 KiB
  const { dir, file } = makeTempFile('parallel.mp4');
  const rangeRequests = [];
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn1.fqnovelvod.com/video.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 3,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (_info, opts) => {
        const range = opts.headers?.Range || '';
        rangeRequests.push(range);
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        assert.ok(m, `expected byte range, got ${range}`);
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${end}/${payload.length}`,
            'content-length': String(slice.length),
          },
          data: Readable.from([slice]),
        };
      },
    });

    assert.equal(res.parallel, true);
    assert.equal(res.receivedBytes, payload.length);
    assert.equal(res.totalBytes, payload.length);
    assert.ok(rangeRequests.length >= 3);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadMediaToFile falls back to single stream when server returns HTTP 200', async () => {
  const payload = crypto.randomBytes(600 * 1024);
  const { dir, file } = makeTempFile('single.mp4');
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn1.fqnovelvod.com/single.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async () => ({
        status: 200,
        headers: { 'content-length': String(payload.length) },
        data: Readable.from([payload.subarray(0, 200 * 1024), payload.subarray(200 * 1024)]),
      }),
    });

    assert.equal(res.parallel, false);
    assert.equal(res.receivedBytes, payload.length);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadMediaToFile fails over to backup CDN variant on chunk error', async () => {
  const payload = crypto.randomBytes(800 * 1024);
  const { dir, file } = makeTempFile('failover.mp4');
  let primaryFails = 0;
  const usedHosts = new Set();
  try {
    const res = await downloadMediaToFile({
      playInfo: {
        url: 'https://cdn-bad.fqnovelvod.com/v.mp4',
        codec: 'h264',
        contentKey: null,
        variants: [
          { url: 'https://cdn-bad.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
          { url: 'https://cdn-good.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
        ],
      },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 2,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (info, opts) => {
        const host = new URL(info.url).hostname;
        usedHosts.add(host);
        const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        if (host === 'cdn-bad.fqnovelvod.com' && start > 0) {
          primaryFails += 1;
          throw new Error('CDN reset');
        }
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
          data: Readable.from([slice]),
        };
      },
    });

    assert.equal(res.parallel, true);
    assert.ok(primaryFails >= 1);
    assert.ok(usedHosts.has('cdn-good.fqnovelvod.com'));
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('global semaphore caps concurrent chunk fetches and abort settles cleanly without EBADF', async () => {
  const payload = crypto.randomBytes(1200 * 1024);
  const { dir, file } = makeTempFile('sem.mp4');
  const sem = createSemaphore(2);
  let inFlight = 0;
  let peakInFlight = 0;
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn-sem.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 4,
      semaphore: sem,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (_info, opts) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        if (start > 0) {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
        }
        await new Promise(r => setTimeout(r, 15));
        if (start > 0) inFlight -= 1;
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
          data: Readable.from([slice]),
        };
      },
    });
    assert.equal(res.parallel, true);
    assert.ok(peakInFlight <= 2, `peak chunk concurrency should be <= 2, got ${peakInFlight}`);
    assert.equal(sem.getActive(), 0);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Verify worker failure aborts siblings before closing fh (no EBADF).
  const { dir: dir2, file: file2 } = makeTempFile('fail-clean.mp4');
  let siblingAborted = false;
  try {
    await assert.rejects(
      downloadMediaToFile({
        playInfo: { url: 'https://cdn-err.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
        tmpPath: file2,
        chunkSize: 256 * 1024,
        minParallelBytes: 512 * 1024,
        concurrency: 2,
        maxRetries: 0,
        semaphore: createSemaphore(4),
        cdnPicker: createCdnLinePicker(),
        requestMedia: async (_info, opts) => {
          const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
          const start = Number(m[1]);
          const end = Math.min(payload.length - 1, Number(m[2]));
          if (start === 0) {
            return {
              status: 206,
              headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
              data: Readable.from([payload.subarray(start, end + 1)]),
            };
          }
          if (start === 256 * 1024) {
            throw new Error('fatal chunk fail');
          }
          return await new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => {
              siblingAborted = true;
              reject(new Error('aborted'));
            }, { once: true });
          });
        },
      }),
      /fatal chunk fail/,
    );
    assert.equal(siblingAborted, true);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('rejects a wrong Content-Range even if the response length matches', async t => {
  const { dir, file } = makeTempFile('invalid-range.mp4');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sem = createSemaphore(1);
  await assert.rejects(downloadMediaToFile({
    playInfo: { url: 'https://cdn.example/video.mp4' }, tmpPath: file, semaphore: sem, maxRetries: 0,
    requestMedia: async () => ({ status: 206, headers: { 'content-range': 'bytes 0-3/8' }, data: Readable.from(['abcd']) }),
  }), { code: 'MEDIA_TRANSFER_ERROR' });
  assert.equal(sem.getActive(), 0);
});

test('a cancelled transfer waiting for a permit cannot open a request or retain a permit', async t => {
  const { dir, file } = makeTempFile('cancelled.mp4');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sem = createSemaphore(1);
  const release = await sem.acquire();
  const controller = new AbortController();
  const done = downloadMediaToFile({
    playInfo: { url: 'https://cdn.example/video.mp4' }, tmpPath: file, semaphore: sem, signal: controller.signal,
    requestMedia: async () => assert.fail('cancelled probe'),
  });
  controller.abort();
  await assert.rejects(done, { code: 'ERR_CANCELED' });
  release();
  assert.equal(sem.getActive(), 0);
});

test('post-processing is bounded, holds paths and reclaims network capacity before retrying', async () => {
  const vm = require('node:vm');
  const main = fs.readFileSync(path.resolve(__dirname, '../../main.js'), 'utf8');
  const tasks = [1, 2, 3, 4].map(id => ({ id, savePath: String(id), status: 'pending' }));
  const posted = [], waiting = new Map();
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const context = vm.createContext({
    downloadQueue: [...tasks], downloadTasks: tasks, MAX_CONCURRENT_DOWNLOADS: 1, activeDownloads: 0,
    MAX_POST_PROCESSING_BACKPRESSURE: 2, runningDownloads: new Set(), runningDownloadPaths: new Set(),
    downloadRuns: new Map(), quitCleanup: false, clearTimeout, setTimeout, repairTaskDestination() {}, sendToRenderer() {},
    async executeDownload(task, { releaseNetworkSlot, resumeNetwork }) {
      const { signal } = new AbortController();
      await releaseNetworkSlot(signal);
      posted.push(task.id);
      await new Promise(resolve => waiting.set(task.id, resolve));
      if (task.id === 1) {
        await resumeNetwork(signal);
        posted.push(10);
      }
    },
  });
  vm.runInContext(main.slice(main.indexOf('// ===== 下载队列调度 ====='), main.indexOf('// ===== 下载分发 =====')), context);
  context.pumpQueue();
  await turn();
  assert.deepEqual(posted.slice().sort((a, b) => a - b), [1, 2]);
  assert.equal(context.activeDownloads, 0);
  assert.equal(vm.runInContext('activePostProcessing', context), 2);
  assert.equal(context.downloadRuns.size, 2);
  assert.equal(context.runningDownloadPaths.has('1'), true);
  waiting.get(1)();
  await turn();
  assert.deepEqual(posted.slice().sort((a, b) => a - b), [1, 2, 3, 10]);
  assert.equal(context.activeDownloads, 0);
  assert.equal(vm.runInContext('activePostProcessing', context), 2);
  waiting.get(2)();
  waiting.get(3)();
  await turn();
  waiting.get(4)();
  await turn();
  assert.equal(context.runningDownloadPaths.size, 0);
  assert.equal(context.downloadRuns.size, 0);
  assert.equal(context.activeDownloads, 0);
  assert.equal(vm.runInContext('activePostProcessing', context), 0);
});

test('a replacement detected by the reservation check is never truncated', async t => {
  const { dir, file } = makeTempFile('reserved.mp4');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, 'foreign data');
  await assert.rejects(downloadMediaToFile({
    playInfo: { url: 'https://cdn.example/video.mp4' }, tmpPath: file,
    checkInput: async () => { throw Object.assign(new Error('changed'), { code: 'EEXIST' }); },
    requestMedia: async () => assert.fail('must not start a transfer'),
  }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'foreign data');
});
