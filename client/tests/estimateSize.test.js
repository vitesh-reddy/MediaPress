import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_BOUNDS,
  VIDEO_BOUNDS,
  estimateImageSize,
  estimateVideoSize,
  formatBytes,
  formatDuration,
  calcSavedPercent,
} from '../src/utils/estimateSize.js';

test('estimateImageSize handles PNG, PNG-alpha, JPEG, fallback without dimensions, and clamping', () => {
  const bytes = 2_000_000;

  const png50 = estimateImageSize(bytes, { width: 1920, height: 1080, format: 'png' }, 50);
  const png95 = estimateImageSize(bytes, { width: 1920, height: 1080, format: 'png' }, 95);
  assert.ok(png50 < png95);

  const alpha50 = estimateImageSize(bytes, { width: 800, height: 600, format: 'png', hasAlpha: true }, 50);
  const alpha95 = estimateImageSize(bytes, { width: 800, height: 600, format: 'png', hasAlpha: true }, 95);
  assert.ok(alpha50 < alpha95);

  const jpg75 = estimateImageSize(bytes, { width: 1920, height: 1080, format: 'jpeg' }, 75);
  assert.ok(jpg75 >= 1024 && jpg75 <= bytes);

  const noDim = estimateImageSize(bytes, {}, IMAGE_BOUNDS.defaultVal);
  assert.ok(noDim >= 1024 && noDim <= bytes);

  // Out-of-bounds clamping
  assert.equal(estimateImageSize(bytes, {}, 10), estimateImageSize(bytes, {}, IMAGE_BOUNDS.min));
  assert.equal(estimateImageSize(bytes, {}, 100), estimateImageSize(bytes, {}, IMAGE_BOUNDS.max));

  // Same or higher quality than known previousSetting short-circuits to originalBytes
  assert.equal(estimateImageSize(216_000, { format: 'jpeg', previousSetting: 55 }, 55), 216_000);
  assert.equal(estimateImageSize(216_000, { format: 'jpeg', alreadyCompressed: true, previousSetting: 55 }, 75), 216_000);
  assert.ok(estimateImageSize(216_000, { format: 'jpeg', alreadyCompressed: true, previousSetting: 55 }, 50) < 216_000);

  // Anchor scaling uses real measured point accurately
  assert.equal(estimateImageSize(2_000_000, {}, 75, { setting: 75, bytes: 420_000 }), 420_000);
  assert.ok(
    estimateImageSize(2_000_000, {}, 85, { setting: 75, bytes: 420_000 }) >
      estimateImageSize(2_000_000, {}, 65, { setting: 75, bytes: 420_000 })
  );
});

test('estimateVideoSize handles h264, hevc, high-bitrate mpeg4, and clamping', () => {
  const bytes = 20_000_000;

  const crf18 = estimateVideoSize(bytes, { codec: 'h264', bitRate: 5_000_000 }, 18);
  const crf22 = estimateVideoSize(bytes, { codec: 'h264', bitRate: 5_000_000 }, VIDEO_BOUNDS.defaultVal);
  const crf30 = estimateVideoSize(bytes, { codec: 'h264', bitRate: 5_000_000 }, 30);
  assert.ok(crf18 > crf22 && crf22 > crf30);

  const hevc = estimateVideoSize(bytes, { codec: 'hevc', bitRate: 4_000_000 }, 22);
  const mpeg4 = estimateVideoSize(bytes, { codec: 'mpeg4', bitRate: 15_000_000 }, 22);
  assert.ok(hevc > mpeg4);

  assert.equal(estimateVideoSize(bytes, {}, 5), estimateVideoSize(bytes, {}, VIDEO_BOUNDS.min));
  assert.equal(estimateVideoSize(bytes, {}, 50), estimateVideoSize(bytes, {}, VIDEO_BOUNDS.max));
});

test('formatBytes, formatDuration, and calcSavedPercent edge cases', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.50 MB');

  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(-10), '0s');
  assert.equal(formatDuration(65_000), '1m 5s');

  assert.equal(calcSavedPercent(0, 100), 0);
  assert.equal(calcSavedPercent(1000, 250), 75);
});
