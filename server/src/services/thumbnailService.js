import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

export const THUMB_SIZE = 96;

/**
 * Deterministic cache filename derived from absolute source path + mtime + size.
 */
export function getThumbnailCacheName(sourcePath, size = 0, mtimeMs = 0) {
  const hash = crypto
    .createHash('sha1')
    .update(`${String(sourcePath).toLowerCase()}|${size}|${Math.floor(mtimeMs)}`)
    .digest('hex')
    .slice(0, 20);
  return `${hash}.jpg`;
}

/**
 * Generate (or reuse cached) 96x96 JPEG thumbnail for an image file.
 * Uses auto-orientation so portrait phone photos display upright.
 */
export async function generateImageThumbnail(inputPath, thumbnailsDir, stats = null) {
  const st = stats || (await fs.stat(inputPath));
  const thumbName = getThumbnailCacheName(inputPath, st.size, st.mtimeMs);
  const thumbPath = path.join(thumbnailsDir, thumbName);

  const exists = await fs.access(thumbPath).then(() => true).catch(() => false);
  if (exists) {
    return { thumbName, thumbPath, thumbUrl: `/thumbnails/${thumbName}`, cached: true };
  }

  await sharp(inputPath, { failOn: 'none' })
    .rotate()
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 70, mozjpeg: false })
    .toFile(thumbPath);

  return { thumbName, thumbPath, thumbUrl: `/thumbnails/${thumbName}`, cached: false };
}

/**
 * Generate (or reuse cached) 96x96 JPEG poster thumbnail for a video file.
 */
export async function generateVideoThumbnail(
  inputPath,
  thumbnailsDir,
  durationSec = 0,
  stats = null,
  ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg'
) {
  const st = stats || (await fs.stat(inputPath));
  const thumbName = getThumbnailCacheName(inputPath, st.size, st.mtimeMs);
  const thumbPath = path.join(thumbnailsDir, thumbName);

  const exists = await fs.access(thumbPath).then(() => true).catch(() => false);
  if (exists) {
    return { thumbName, thumbPath, thumbUrl: `/thumbnails/${thumbName}`, cached: true };
  }

  const seekTime = durationSec > 2 ? '1' : '0';
  try {
    await execFileAsync(ffmpegBin, [
      '-y',
      '-loglevel', 'error',
      '-ss', seekTime,
      '-i', inputPath,
      '-vframes', '1',
      '-vf', `scale=${THUMB_SIZE}:${THUMB_SIZE}:force_original_aspect_ratio=increase,crop=${THUMB_SIZE}:${THUMB_SIZE}`,
      '-q:v', '6',
      thumbPath,
    ]);
    const created = await fs.access(thumbPath).then(() => true).catch(() => false);
    if (!created) return { thumbName: '', thumbPath: '', thumbUrl: '', cached: false };
    return { thumbName, thumbPath, thumbUrl: `/thumbnails/${thumbName}`, cached: false };
  } catch {
    return { thumbName: '', thumbPath: '', thumbUrl: '', cached: false };
  }
}
