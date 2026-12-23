import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatClock,
  formatElapsed,
  moveItemInGroup,
  sortGroupItems,
  applySectionDefault,
  resetSectionDefaults,
  toggleFileDefault,
  updateFileSetting,
  getCompressionActionState,
  getCopyBackTargets,
} from '../src/utils/fileState.js';
import { IMAGE_BOUNDS } from '../src/utils/estimateSize.js';

const sampleFiles = () => [
  {
    fileId: 'img-b',
    originalName: 'b.jpg',
    mediaType: 'image',
    originalBytes: 1_000_000,
    modifiedAt: 1_700_000_000_000,
    metadata: { width: 1000, height: 1000, format: 'jpeg' },
    useDefault: true,
    settingValue: 75,
    lastCompressedSetting: 75,
    expectedBytes: 300_000,
    status: 'completed',
  },
  {
    fileId: 'img-a',
    originalName: 'a.jpg',
    mediaType: 'image',
    originalBytes: 3_000_000,
    modifiedAt: 1_700_086_400_000,
    metadata: { width: 2000, height: 1500, format: 'jpeg' },
    useDefault: true,
    settingValue: 75,
    lastCompressedSetting: 75,
    expectedBytes: 900_000,
    status: 'completed',
  },
  {
    fileId: 'vid-1',
    originalName: 'clip.mp4',
    mediaType: 'video',
    originalBytes: 10_000_000,
    metadata: { codec: 'h264', bitRate: 5_000_000 },
    useDefault: true,
    settingValue: 22,
    lastCompressedSetting: 22,
    expectedBytes: 4_600_000,
    status: 'completed',
  },
];

test('IMAGE_BOUNDS uses step 5 (50..95)', () => {
  assert.equal(IMAGE_BOUNDS.min, 50);
  assert.equal(IMAGE_BOUNDS.max, 95);
  assert.equal(IMAGE_BOUNDS.step, 5);
  assert.equal(IMAGE_BOUNDS.defaultVal, 75);
});

test('moveItemInGroup reorders within same mediaType and respects boundaries', () => {
  const files = sampleFiles();
  assert.deepEqual(moveItemInGroup(files, 'img-b', -1).map((f) => f.fileId), ['img-b', 'img-a', 'vid-1']);
  const moved = moveItemInGroup(files, 'img-b', 1);
  assert.deepEqual(moved.map((f) => f.fileId), ['img-a', 'img-b', 'vid-1']);
  assert.deepEqual(moveItemInGroup(moved, 'vid-1', -1).map((f) => f.fileId), ['img-a', 'img-b', 'vid-1']);
});

test('sortGroupItems sorts only target mediaType group', () => {
  const files = sampleFiles();
  assert.deepEqual(
    sortGroupItems(files, 'image', 'name-asc').filter((f) => f.mediaType === 'image').map((f) => f.originalName),
    ['a.jpg', 'b.jpg']
  );
  assert.deepEqual(
    sortGroupItems(files, 'image', 'size-asc').filter((f) => f.mediaType === 'image').map((f) => f.fileId),
    ['img-b', 'img-a']
  );
  assert.deepEqual(
    sortGroupItems(files, 'image', 'size-desc').filter((f) => f.mediaType === 'image').map((f) => f.fileId),
    ['img-a', 'img-b']
  );
  assert.deepEqual(
    sortGroupItems(files, 'image', 'date-desc').filter((f) => f.mediaType === 'image').map((f) => f.fileId),
    ['img-a', 'img-b']
  );
  assert.deepEqual(
    sortGroupItems(files, 'image', 'date-asc').filter((f) => f.mediaType === 'image').map((f) => f.fileId),
    ['img-b', 'img-a']
  );
});

test('smart change tracking disables button when up-to-date, enables Re-compress Changed, and reverts cleanly', () => {
  let files = sampleFiles();
  assert.equal(getCompressionActionState(files).mode, 'up-to-date');
  assert.equal(getCompressionActionState(files).disabled, true);

  files = toggleFileDefault(files, 'img-b', false, 75);
  assert.equal(files[0].status, 'completed');
  files = updateFileSetting(files, 'img-b', 65);
  assert.equal(files[0].status, 'modified');
  assert.equal(getCompressionActionState(files).label, 'Re-compress Changed (1)');

  files = updateFileSetting(files, 'img-b', 75);
  assert.equal(files[0].status, 'completed');
  assert.equal(getCompressionActionState(files).disabled, true);

  files = updateFileSetting(files, 'img-b', 65);
  files = applySectionDefault(files, 'image', 85);
  assert.equal(files[0].settingValue, 65);
  assert.equal(files[1].settingValue, 85);
  assert.equal(getCompressionActionState(files).label, 'Re-compress Changed (2)');

  files = resetSectionDefaults(files, 'image', 75);
  assert.equal(files[0].useDefault, true);
  assert.equal(files[0].settingValue, 75);
  assert.equal(files[0].status, 'completed');
  assert.equal(files[1].settingValue, 85);
});

test('formatClock, formatElapsed, and getCopyBackTargets handle edge cases', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(65_000), '01:05');
  assert.equal(formatClock(3_661_000), '1:01:01');

  assert.equal(formatElapsed(320), '0.3s');
  assert.equal(formatElapsed(4200), '4.2s');
  assert.equal(formatElapsed(14_000), '00:14');

  const targets = getCopyBackTargets([
    { fileId: '1', status: 'completed', outputPath: 'C:\\out\\1.jpg' },
    { fileId: '2', status: 'modified', outputPath: 'C:\\out\\2.jpg' },
    { fileId: '3', status: 'idle', outputPath: '' },
    { fileId: '4', status: 'failed', outputPath: 'C:\\out\\4.jpg' },
  ]);
  assert.deepEqual(targets.map((t) => t.fileId), ['1', '2']);
});
