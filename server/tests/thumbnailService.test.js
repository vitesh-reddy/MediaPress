import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {
  THUMB_SIZE,
  getThumbnailCacheName,
  generateImageThumbnail,
} from '../src/services/thumbnailService.js';

test('getThumbnailCacheName is deterministic and case-insensitive for paths', () => {
  const a = getThumbnailCacheName('C:\\Photos\\IMG.JPG', 1234, 99999);
  const b = getThumbnailCacheName('c:\\photos\\img.jpg', 1234, 99999);
  assert.equal(a, b);
  assert.ok(a.endsWith('.jpg'));
});

test('generateImageThumbnail creates 96x96 JPEG and caches on second call', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-th-'));
  const imgPath = path.join(tmpDir, 'big.png');
  const thumbsDir = path.join(tmpDir, 'thumbs');
  await fs.mkdir(thumbsDir, { recursive: true });

  try {
    await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 220, g: 90, b: 30 } },
    })
      .png()
      .toFile(imgPath);

    const first = await generateImageThumbnail(imgPath, thumbsDir);
    assert.equal(first.cached, false);
    const meta = await sharp(first.thumbPath).metadata();
    assert.equal(meta.width, THUMB_SIZE);
    assert.equal(meta.height, THUMB_SIZE);

    const second = await generateImageThumbnail(imgPath, thumbsDir);
    assert.equal(second.cached, true);
    assert.equal(second.thumbUrl, first.thumbUrl);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
