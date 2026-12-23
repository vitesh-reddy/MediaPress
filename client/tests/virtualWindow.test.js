import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVisibleRange } from '../src/utils/virtualWindow.js';

test('computeVisibleRange handles empty list, start, middle of 5000 items, and bottom clamping', () => {
  assert.deepEqual(
    computeVisibleRange({ scrollTop: 0, viewportHeight: 500, itemCount: 0, rowHeight: 68 }),
    { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 }
  );

  const top = computeVisibleRange({
    scrollTop: 0,
    viewportHeight: 408,
    itemCount: 5000,
    rowHeight: 68,
    overscan: 3,
  });
  assert.equal(top.startIndex, 0);
  assert.equal(top.endIndex, 9);
  assert.equal(top.totalHeight, 5000 * 68);

  const mid = computeVisibleRange({
    scrollTop: 68 * 100,
    viewportHeight: 408,
    itemCount: 5000,
    rowHeight: 68,
    overscan: 2,
  });
  assert.equal(mid.startIndex, 98);
  assert.equal(mid.endIndex, 108);
  assert.equal(mid.offsetTop, 98 * 68);

  const bottom = computeVisibleRange({
    scrollTop: 68 * 4995,
    viewportHeight: 500,
    itemCount: 5000,
    rowHeight: 68,
    overscan: 4,
  });
  assert.equal(bottom.endIndex, 5000);
});
