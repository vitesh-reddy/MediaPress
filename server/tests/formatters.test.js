import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  preserveTimestamps,
  sanitizeFilename,
  isImageExtension,
  isVideoExtension,
  isMediaExtension,
  isTempPath,
  posixQuote,
  runWithConcurrency,
} from '../src/utils/formatters.js';

test('sanitizeFilename strips traversal and invalid Windows chars', () => {
  assert.equal(sanitizeFilename('../../evil<file>:name?.jpg'), 'evil_file__name_.jpg');
  assert.equal(sanitizeFilename(''), 'file');
  assert.equal(sanitizeFilename('normal-photo_01.png'), 'normal-photo_01.png');
});

test('extension checks handle all supported and unsupported types', () => {
  for (const ext of ['.jpg', '.jpeg', '.JPG', '.png', '.PNG', '.webp']) {
    assert.equal(isImageExtension(ext), true);
    assert.equal(isVideoExtension(ext), false);
    assert.equal(isMediaExtension(ext), true);
  }
  for (const ext of ['.mp4', '.MP4', '.mov', '.mkv', '.avi']) {
    assert.equal(isVideoExtension(ext), true);
    assert.equal(isImageExtension(ext), false);
    assert.equal(isMediaExtension(ext), true);
  }
  for (const ext of ['.pdf', '.docx', '.txt', '']) {
    assert.equal(isMediaExtension(ext), false);
  }
});

test('isTempPath detects OS temp and Windows AppData Local Temp', () => {
  const tmpFile = path.join(os.tmpdir(), 'DANO_123.jpg');
  assert.equal(isTempPath(tmpFile), true);
  assert.equal(isTempPath('C:\\Users\\example\\AppData\\Local\\Temp\\abc\\img.jpg'), true);
  assert.equal(isTempPath('C:\\Users\\example\\Documents\\Photos\\img.jpg'), false);
  assert.equal(isTempPath(''), false);
});

test('posixQuote escapes single quotes safely', () => {
  assert.equal(posixQuote("/sdcard/Mom's Photos/a.jpg"), "'/sdcard/Mom'\\''s Photos/a.jpg'");
});

test('runWithConcurrency preserves order and caps active workers', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [1, 2, 3, 4, 5, 6];
  const out = await runWithConcurrency(items, 2, async (n) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 15));
    active--;
    return n * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);
  assert.ok(maxActive <= 2, `expected maxActive <= 2, got ${maxActive}`);
});

test('preserveTimestamps copies mtime from src to dest and handles missing src safely', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-ts-'));
  const src = path.join(tmpDir, 'src.txt');
  const dest = path.join(tmpDir, 'dest.txt');
  try {
    await fs.writeFile(src, 'a');
    await fs.writeFile(dest, 'b');
    const customDate = new Date('2022-05-10T12:00:00Z');
    await fs.utimes(src, customDate, customDate);

    await preserveTimestamps(src, dest);
    const destStat = await fs.stat(dest);
    assert.equal(Math.floor(destStat.mtimeMs / 1000), Math.floor(customDate.getTime() / 1000));

    await preserveTimestamps(path.join(tmpDir, 'missing.txt'), dest);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
