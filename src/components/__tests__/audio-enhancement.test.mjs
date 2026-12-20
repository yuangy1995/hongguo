import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAudioEnhancement,
  isAudioEnhancementActive,
  audioPresetParameters,
  applyAudioEnhancementToVideo,
  disposeAudioEnhancementForVideo,
} from '../../audioEnhancement.js';

test('normalizeAudioEnhancement clamps gain and validates preset', () => {
  assert.deepEqual(normalizeAudioEnhancement(null), { preset: 'off', gain: 100 });
  assert.deepEqual(normalizeAudioEnhancement({ preset: 'unknown', gain: 999 }), { preset: 'off', gain: 300 });
  assert.deepEqual(normalizeAudioEnhancement({ preset: 'night', gain: 145 }), { preset: 'night', gain: 150 });
  assert.equal(isAudioEnhancementActive({ preset: 'off', gain: 100 }), false);
  assert.equal(isAudioEnhancementActive({ preset: 'off', gain: 150 }), true);
  assert.equal(isAudioEnhancementActive({ preset: 'normalize', gain: 100 }), true);
});

test('applyAudioEnhancementToVideo stays lazy when off+100% and binds AudioContext once per video', () => {
  let ctxCreated = 0;
  let resumed = 0;
  let closed = 0;
  let disconnected = 0;
  class FakeAudioContext {
    constructor() { ctxCreated++; this.state = 'suspended'; this.destination = {}; }
    resume() { resumed++; this.state = 'running'; return Promise.resolve(); }
    close() { closed++; this.state = 'closed'; return Promise.resolve(); }
    createMediaElementSource() { return { connect() {}, disconnect() { disconnected++; } }; }
    createBiquadFilter() { return { type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect() {}, disconnect() { disconnected++; } }; }
    createDynamicsCompressor() { return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {}, disconnect() { disconnected++; } }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() { disconnected++; } }; }
  }
  const video = {};

  // Default off + 100% does NOT create AudioContext
  const idle = applyAudioEnhancementToVideo(video, { preset: 'off', gain: 100 }, FakeAudioContext);
  assert.equal(idle.attached, false);
  assert.equal(ctxCreated, 0);

  // Activating vocal preset creates context once and resumes it
  const vocal = applyAudioEnhancementToVideo(video, { preset: 'vocal', gain: 150 }, FakeAudioContext);
  assert.equal(vocal.attached, true);
  assert.equal(ctxCreated, 1);
  assert.equal(resumed, 1);
  assert.equal(vocal.params.midGain, 5.5);

  // Switching to night reuses the same AudioContext graph
  const night = applyAudioEnhancementToVideo(video, { preset: 'night', gain: 100 }, FakeAudioContext);
  assert.equal(night.attached, true);
  assert.equal(ctxCreated, 1);
  assert.equal(night.params.compressor.ratio, 10);

  // Returning to off + 100% flattens gain without creating a new context
  const off = applyAudioEnhancementToVideo(video, { preset: 'off', gain: 100 }, FakeAudioContext);
  assert.equal(off.attached, true);
  assert.equal(off.active, false);
  assert.equal(audioPresetParameters({ preset: 'off', gain: 100 }).outputGain, 1);
  assert.equal(closed, 0);

  // Disposing disconnects all nodes and closes AudioContext idempotently
  assert.equal(disposeAudioEnhancementForVideo(video), true);
  assert.equal(disconnected, 6);
  assert.equal(closed, 1);
  assert.equal(disposeAudioEnhancementForVideo(video), false);
  assert.equal(closed, 1);
});
