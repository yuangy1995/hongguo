import test from 'node:test';
import assert from 'node:assert/strict';
import { createStallMonitor, getBufferedEnd, STALL_TIMEOUT_MS, MAX_STALL_RETRIES } from '../playerStallRecovery.mjs';

test('getBufferedEnd reads covering range or maximum buffered end safely', () => {
  assert.equal(getBufferedEnd(null, 0), 0);
  const video = {
    buffered: {
      length: 2,
      start: i => (i === 0 ? 0 : 20),
      end: i => (i === 0 ? 12.5 : 35),
    },
  };
  assert.equal(getBufferedEnd(video, 5), 12.5);
  assert.equal(getBufferedEnd(video, 22), 35);
  assert.equal(getBufferedEnd(video, 15), 35);
});

test('stall monitor triggers retry after 8s freeze with flat buffer, max 2 retries then exhausted', () => {
  const m = createStallMonitor({ timeoutMs: STALL_TIMEOUT_MS, maxRetries: MAX_STALL_RETRIES });
  let t = 1000;
  // Normal start
  assert.equal(m.sample({ key: 'S:1', now: t, readyState: 3, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 }).action, 'playing');
  // 7s frozen: not yet
  assert.equal(m.sample({ key: 'S:1', now: t + 7000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 }).action, 'stalling');
  // 8s frozen: 1st retry
  const r1 = m.sample({ key: 'S:1', now: t + 8000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 });
  assert.equal(r1.action, 'retry');
  assert.equal(r1.attempt, 1);
  assert.equal(r1.resumeTime, 10);

  // Stalls again -> 2nd retry
  t += 10000;
  m.sample({ key: 'S:1', now: t, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 });
  const r2 = m.sample({ key: 'S:1', now: t + 8000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 });
  assert.equal(r2.action, 'retry');
  assert.equal(r2.attempt, 2);

  // Stalls 3rd time -> exhausted once, never loops
  t += 10000;
  m.sample({ key: 'S:1', now: t, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 });
  assert.equal(m.sample({ key: 'S:1', now: t + 8000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 }).action, 'exhausted');
  assert.equal(m.sample({ key: 'S:1', now: t + 18000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 10, bufferedEnd: 12 }).action, 'idle');
});

test('growing buffer during slow load never falsely triggers stall retry', () => {
  const m = createStallMonitor({ timeoutMs: 8000, maxRetries: 2 });
  m.sample({ key: 'S:1', now: 0, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 5, bufferedEnd: 6 });
  assert.equal(m.sample({ key: 'S:1', now: 5000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 5, bufferedEnd: 7 }).action, 'buffering');
  assert.equal(m.sample({ key: 'S:1', now: 10000, readyState: 2, paused: false, ended: false, seeking: false, currentTime: 5, bufferedEnd: 8.5 }).action, 'buffering');
  assert.equal(m.retries, 0);
});

test('metadata arrival timeout triggers automatic retry and resets on episode switch or smooth progress', () => {
  const m = createStallMonitor({ timeoutMs: 8000, maxRetries: 2 });
  assert.equal(m.sample({ key: 'S:1', now: 0, readyState: 0, paused: true, ended: false, seeking: false, currentTime: 0, bufferedEnd: 0, waitingForMetadata: true }).action, 'waiting-metadata');
  const retry = m.sample({ key: 'S:1', now: 8000, readyState: 0, paused: true, ended: false, seeking: false, currentTime: 0, bufferedEnd: 0, waitingForMetadata: true });
  assert.equal(retry.action, 'retry');
  assert.equal(retry.reason, 'metadata');

  // Advancing >= 5s resets retry budget
  m.sample({ key: 'S:1', now: 9000, readyState: 4, paused: false, ended: false, seeking: false, currentTime: 1, bufferedEnd: 10 });
  m.sample({ key: 'S:1', now: 15000, readyState: 4, paused: false, ended: false, seeking: false, currentTime: 6, bufferedEnd: 15 });
  assert.equal(m.retries, 0);

  // Switching episode resets state
  m.sample({ key: 'S:2', now: 16000, readyState: 4, paused: false, ended: false, seeking: false, currentTime: 0, bufferedEnd: 5 });
  assert.equal(m.retries, 0);
});
