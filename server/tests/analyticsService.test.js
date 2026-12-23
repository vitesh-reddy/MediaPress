import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAnalytics } from '../src/services/analyticsService.js';

test('computeAnalytics ignores orphaned/pending/failed files and deduplicates unique mode accurately', () => {
  const jobs = [
    // Newest run: re-compressed a.jpg at Q 55 (should win in unique mode)
    {
      jobId: 'j3',
      status: 'completed',
      totalDurationMs: 5000,
      createdAt: '2026-12-23T08:00:00.000Z',
      files: [
        {
          fileId: 'f1-new',
          originalName: 'a.jpg',
          relativePath: 'Trip\\a.jpg',
          mediaType: 'image',
          origin: 'adb',
          originalBytes: 2_000_000,
          expectedBytes: 600_000,
          compressedBytes: 500_000,
          settingValue: 55,
          durationMs: 1200,
          status: 'completed',
          keptOriginal: false,
        },
      ],
    },
    // Cancelled run: 1 completed video, 1 pending video (pending must be ignored)
    {
      jobId: 'j2',
      status: 'cancelled',
      totalDurationMs: 10_000,
      createdAt: '2026-12-22T10:00:00.000Z',
      files: [
        {
          fileId: 'f1-old',
          originalName: 'a.jpg',
          relativePath: 'Trip\\a.jpg',
          mediaType: 'image',
          origin: 'pc',
          originalBytes: 2_000_000,
          expectedBytes: 900_000,
          compressedBytes: 1_000_000,
          settingValue: 75,
          durationMs: 1000,
          status: 'completed',
          keptOriginal: false,
        },
        {
          fileId: 'v1',
          originalName: 'clip.mp4',
          relativePath: 'Trip\\clip.mp4',
          mediaType: 'video',
          origin: 'adb',
          originalBytes: 10_000_000,
          expectedBytes: 5_000_000,
          compressedBytes: 5_000_000,
          settingValue: 28,
          durationMs: 9000,
          status: 'completed',
          keptOriginal: false,
        },
        {
          fileId: 'v-pending',
          originalName: 'skip.mp4',
          relativePath: 'Trip\\skip.mp4',
          mediaType: 'video',
          origin: 'adb',
          originalBytes: 50_000_000,
          status: 'pending',
        },
        {
          fileId: 'v-fail',
          originalName: 'bad.mp4',
          relativePath: 'Trip\\bad.mp4',
          mediaType: 'video',
          origin: 'adb',
          originalBytes: 30_000_000,
          status: 'failed',
        },
      ],
    },
    // Orphaned processing run (must contribute 0 bytes saved)
    {
      jobId: 'j1',
      status: 'processing',
      totalOriginalBytes: 500_000_000,
      totalCompressedBytes: 0,
      totalDurationMs: 0,
      createdAt: '2026-12-20T09:00:00.000Z',
      files: [
        {
          fileId: 'ghost',
          originalName: 'ghost.mp4',
          mediaType: 'video',
          originalBytes: 500_000_000,
          status: 'pending',
        },
      ],
    },
  ];

  const uniq = computeAnalytics(jobs, { mode: 'unique' });
  assert.equal(uniq.runs.total, 3);
  assert.equal(uniq.runs.completed, 1);
  assert.equal(uniq.runs.cancelled, 1);
  assert.equal(uniq.runs.interrupted, 1);
  assert.equal(uniq.runs.totalWallClockMs, 15_000);
  assert.equal(uniq.failedFileCount, 1);
  assert.equal(uniq.uniqueFileCount, 2);
  assert.equal(uniq.allCompletedCount, 3);
  assert.equal(uniq.duplicateCount, 1);
  // Latest a.jpg (2M -> 500K) + clip.mp4 (10M -> 5M)
  assert.equal(uniq.totals.originalBytes, 12_000_000);
  assert.equal(uniq.totals.compressedBytes, 5_500_000);
  assert.equal(uniq.totals.savedBytes, 6_500_000);
  assert.equal(uniq.bySetting.image.length, 1);
  assert.equal(uniq.bySetting.image[0].setting, 55);
  assert.equal(uniq.topFolders[0].folder, 'Trip');
  // Estimate accuracy: a.jpg (+5% error), clip.mp4 (0% error) -> mean abs 2.5%, 100% within 10%
  assert.equal(uniq.estimateAccuracy.sampleCount, 2);
  assert.equal(uniq.estimateAccuracy.meanAbsErrorPct, 2.5);
  assert.equal(uniq.estimateAccuracy.within10PctShare, 100);

  const all = computeAnalytics(jobs, { mode: 'all' });
  assert.equal(all.totals.count, 3);
  assert.equal(all.totals.originalBytes, 14_000_000);
  assert.equal(all.totals.compressedBytes, 6_500_000);
  assert.equal(all.bySetting.image.length, 2);

  // Empty input handles cleanly
  const empty = computeAnalytics([]);
  assert.equal(empty.totals.count, 0);
  assert.equal(empty.estimateAccuracy.sampleCount, 0);
});

test('computeAnalytics extracts folder name from sourcePath when relativePath has no folder prefix', () => {
  const res = computeAnalytics([
    {
      jobId: 'flat-1',
      status: 'completed',
      totalDurationMs: 1000,
      createdAt: '2026-12-23T08:00:00.000Z',
      files: [
        {
          fileId: 'solo',
          originalName: 'shot.jpg',
          relativePath: 'shot.jpg',
          sourcePath: 'C:\\Users\\example\\Documents\\Compressor\\Tada\\shot.jpg',
          mediaType: 'image',
          origin: 'pc',
          originalBytes: 1_000_000,
          expectedBytes: 500_000,
          compressedBytes: 400_000,
          settingValue: 75,
          durationMs: 300,
          status: 'completed',
        },
      ],
    },
  ]);
  assert.equal(res.topFolders[0].folder, 'Tada');
  assert.equal(res.topSavers[0].folder, 'Tada');
});
