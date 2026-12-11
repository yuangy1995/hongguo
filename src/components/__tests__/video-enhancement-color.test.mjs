import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeColorAdjustment,
  isDefaultColorAdjustment,
  buildVideoFilterCss,
} from '../../videoEnhancement.js';

test('color adjustment normalization clamps bounds and detects defaults', () => {
  assert.deepEqual(normalizeColorAdjustment(null), { brightness: 100, contrast: 100, saturate: 100, warmth: 0 });
  assert.equal(isDefaultColorAdjustment(null), true);
  assert.deepEqual(normalizeColorAdjustment({ brightness: 300, contrast: 10, saturate: -5, warmth: 99 }), {
    brightness: 150, contrast: 50, saturate: 0, warmth: 50,
  });
  assert.equal(isDefaultColorAdjustment({ brightness: 110 }), false);
});

test('buildVideoFilterCss emits empty string on defaults and combines sharpen + color filters', () => {
  assert.equal(buildVideoFilterCss({}), '');
  assert.equal(buildVideoFilterCss({ sharpenFilterId: 'f1' }), 'url(#f1)');
  assert.equal(
    buildVideoFilterCss({ sharpenFilterId: 'f1', color: { brightness: 115, contrast: 110, saturate: 120, warmth: 20 } }),
    'url(#f1) brightness(1.15) contrast(1.10) saturate(1.20) sepia(0.090)'
  );
  assert.equal(
    buildVideoFilterCss({ color: { warmth: -20 } }),
    'hue-rotate(-7deg)'
  );
});
