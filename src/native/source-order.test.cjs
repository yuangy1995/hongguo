const assert = require('node:assert/strict');
const { test } = require('node:test');
const order = require('./source-order');

test('playback source order drops unknowns, duplicates and appends missing providers', () => {
  assert.deepEqual(order.getSourceOrder(), ['openhongguo', 'sdk', 'app', 'web', 'app_race']);
  assert.deepEqual(order.normalizeSourceOrder(['sdk', 'bad', 'sdk', 'app']), ['sdk', 'app', 'openhongguo', 'web', 'app_race']);
  assert.deepEqual(order.normalizeSourceOrder([]), ['openhongguo', 'sdk', 'app', 'web', 'app_race']);
  assert.deepEqual(order.setSourceOrder(['web', 'sdk']), ['web', 'sdk', 'openhongguo', 'app', 'app_race']);
  assert.deepEqual(order.getSourceOrder(), ['web', 'sdk', 'openhongguo', 'app', 'app_race']);
  order.setSourceOrder(['openhongguo', 'sdk', 'app', 'web', 'app_race']);
});

test('legacy preferences keep every existing provider enabled in the saved order until opt-in', () => {
  const saved = ['web', 'app', 'openhongguo', 'sdk'];
  assert.deepEqual(order.normalizeUserSourceOrder(saved), [...saved, 'app_race']);
  assert.deepEqual(order.getEnabledSourceOrder(saved), saved);
  assert.deepEqual(order.normalizeDisabledSources(undefined, saved), ['app_race']);
  assert.deepEqual(order.getEnabledSourceOrder(saved, []), [...saved, 'app_race']);
});

test('disabled provider preferences deduplicate and keep at least the first source available', () => {
  try {
    order.setSourceOrder(['app_race', 'web']);
    order.setDisabledSources(['sdk', 'bad', 'sdk', 'openhongguo', 'app']);
    assert.deepEqual(order.getDisabledSources(), ['sdk', 'openhongguo', 'app']);
    assert.deepEqual(order.getEnabledSourceOrder(), ['app_race', 'web']);
    order.setDisabledSources(order.SOURCE_IDS);
    assert.deepEqual(order.getEnabledSourceOrder(), ['app_race']);
  } finally {
    order.setDisabledSources(undefined);
    order.setSourceOrder(undefined);
  }
});
