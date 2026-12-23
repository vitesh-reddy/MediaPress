import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVideoWorkUnits,
  computeActiveVideoEtaMs,
  computeBatchEta,
} from '../src/utils/estimateEta.js';

test('getVideoWorkUnits scales by pixel-seconds (4K ~ 4x 1080p) with safe fallbacks', () => {
  const hd = getVideoWorkUnits({ metadata: { width: 1920, height: 1080, duration: 30 } });
  const uhd = getVideoWorkUnits({ metadata: { width: 3840, height: 2160, duration: 30 } });
  assert.equal(hd, 30);
  assert.equal(uhd, 120);

  assert.equal(getVideoWorkUnits({ metadata: { duration: 15 } }), 15);
  assert.ok(getVideoWorkUnits({ originalBytes: 10 * 1024 * 1024 }) > 0);
});

test('computeActiveVideoEtaMs matches real screenshot scenario (91% at 06:01 -> ~36s left)', () => {
  const now = 1_000_000;
  const elapsedMs = 361_000; // 06:01
  const item = {
    mediaType: 'video',
    status: 'processing',
    progress: 91,
    startedAt: now - elapsedMs,
  };
  const eta = computeActiveVideoEtaMs(item, now);
  // 361s * 9 / 91 = ~35.7s
  assert.ok(eta >= 35_000 && eta <= 36_500, `expected ~35.7s, got ${eta}`);

  // Returns 0 before enough progress/time has elapsed
  assert.equal(computeActiveVideoEtaMs({ ...item, progress: 1 }, now), 0);
  assert.equal(computeActiveVideoEtaMs({ ...item, startedAt: now - 500 }, now), 0);
});

test('computeBatchEta projects remaining queued videos from active video pixel-second rate', () => {
  const now = 1_000_000;
  const files = [
    // 41 fast images already completed (must NOT skew video ETA!)
    ...Array.from({ length: 41 }, (_, i) => ({
      fileId: `img-${i}`,
      mediaType: 'image',
      status: 'completed',
      durationMs: 2500,
    })),
    // Video #1: 1080p 33s at 91% after 361s
    {
      fileId: 'v1',
      mediaType: 'video',
      status: 'processing',
      progress: 91,
      startedAt: now - 361_000,
      metadata: { width: 1920, height: 1080, duration: 33 },
    },
    // Video #2: 1080p 33s queued -> should take ~397s (~6m37s)
    {
      fileId: 'v2',
      mediaType: 'video',
      status: 'pending',
      metadata: { width: 1920, height: 1080, duration: 33 },
    },
  ];

  const { etaMs, etaPending, activeVideoEtaMs } = computeBatchEta({
    files,
    nowMs: now,
    isCompressing: true,
  });

  assert.equal(etaPending, false);
  assert.ok(activeVideoEtaMs >= 35_000 && activeVideoEtaMs <= 36_500);
  // Active remaining (~35.7s) + queued (~396.7s) = ~432s (~7m12s), NOT ~2 minutes!
  assert.ok(etaMs >= 420_000 && etaMs <= 445_000, `expected ~432s, got ${etaMs}`);
});

test('computeBatchEta returns pending when no progress data exists yet', () => {
  const res = computeBatchEta({
    files: [{ fileId: 'v1', mediaType: 'video', status: 'processing', progress: 0, startedAt: 1000 }],
    nowMs: 1200,
    isCompressing: true,
  });
  assert.equal(res.etaMs, 0);
  assert.equal(res.etaPending, true);
});
