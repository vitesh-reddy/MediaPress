import sharp from 'sharp';
import os from 'node:os';
import fs from 'node:fs/promises';
import { preserveSingleTimestamp } from './timestampService.js';

// Disable libvips cache so batch runs on low-RAM PCs release decoded buffers immediately.
sharp.cache(false);

export const IMAGE_DEFAULTS = {
  defaultQuality: 75,
  minQuality: 50,
  maxQuality: 95,
  step: 5,
};

export function getImageConcurrency({
  cpuCount = os.cpus().length || 4,
  freeMemBytes = os.freemem(),
  maxConcurrency = 10,
} = {}) {
  const cpuCap = Math.max(2, cpuCount - 1);
  const freeMB = freeMemBytes / (1024 * 1024);
  const ramCap = Math.max(5, Math.floor(Math.max(450, freeMB - 150) / 95));
  return Math.max(2, Math.min(Math.max(2, maxConcurrency), cpuCap, ramCap));
}

export async function inspectImage(filePath, fileBytes = 0) {
  const meta = await sharp(filePath, { failOn: 'none' }).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  const format = meta.format || 'jpeg';
  const hasAlpha = Boolean(meta.hasAlpha);

  // Flag JPEGs that are already very tightly compressed (< 0.18 bytes/pixel)
  const pixels = width * height;
  const alreadyCompressed =
    (format === 'jpeg' || format === 'jpg') && pixels > 0 && fileBytes > 0
      ? fileBytes / pixels < 0.18
      : false;

  return {
    width,
    height,
    format,
    hasAlpha,
    alreadyCompressed,
  };
}

export function estimateImageSize(
  originalBytes,
  metadata = {},
  quality = IMAGE_DEFAULTS.defaultQuality
) {
  const q = Math.min(IMAGE_DEFAULTS.maxQuality, Math.max(IMAGE_DEFAULTS.minQuality, Number(quality) || 75));
  const {
    width = 0,
    height = 0,
    format = '',
    hasAlpha = false,
    alreadyCompressed = false,
    previousSetting = null,
  } = metadata;

  // Same or higher quality than known previous setting -> ~0% savings (Never-Grow Guard keeps original).
  if (previousSetting !== null && previousSetting !== undefined && q >= previousSetting) {
    return originalBytes;
  }

  let estimated;
  if (previousSetting !== null && previousSetting !== undefined && q < previousSetting) {
    const scale = Math.exp(0.024 * (q - previousSetting));
    estimated = Math.round(originalBytes * scale);
  } else if (alreadyCompressed && (format === 'jpeg' || format === 'jpg')) {
    const scale = 0.72 + ((q - 50) / 45) * 0.28;
    estimated = Math.round(originalBytes * scale);
  } else if (width > 0 && height > 0) {
    const pixels = width * height;
    // Calibrated against real camera photos (e.g. 12-50MP outdoor shots at Q55-Q75)
    const bpp = 0.24 * Math.exp(0.032 * q);
    const pixelEstimate = Math.round((pixels * bpp) / 8);

    if (format === 'png' && hasAlpha) {
      const pngScale = 0.30 + ((q - 50) / 45) * 0.35;
      estimated = Math.round(originalBytes * pngScale);
    } else if (format === 'jpeg' || format === 'jpg') {
      const relScale = Math.min(1, 0.32 + ((q - 50) / 45) * 0.62);
      estimated = Math.round(Math.min(pixelEstimate, originalBytes * relScale));
    } else {
      estimated = Math.round(Math.min(pixelEstimate, originalBytes * 0.8));
    }
  } else {
    const base = 0.25 + ((q - 50) / 45) * 0.55;
    estimated = Math.round(originalBytes * base);
  }

  return Math.max(1024, Math.min(originalBytes, estimated));
}

function buildImagePipeline(inputPath, quality, metadata) {
  const q = Math.min(IMAGE_DEFAULTS.maxQuality, Math.max(IMAGE_DEFAULTS.minQuality, Math.round(quality)));
  const pipeline = sharp(inputPath, { failOn: 'none' }).withMetadata();
  if (metadata.format === 'png' && metadata.hasAlpha) {
    return pipeline.png({ compressionLevel: 9, palette: true, quality: q, effort: 10 });
  }
  return pipeline.jpeg({ quality: q, mozjpeg: true });
}

export async function compressImage(
  inputPath,
  outputPath,
  quality = IMAGE_DEFAULTS.defaultQuality,
  metadata = null,
  { skipCreationTime = false } = {}
) {
  const meta = metadata || (await inspectImage(inputPath));
  await buildImagePipeline(inputPath, quality, meta).toFile(outputPath);

  if (skipCreationTime) {
    try {
      const stats = await fs.stat(inputPath);
      await fs.utimes(outputPath, stats.atime, stats.mtime);
    } catch {
      // Non-fatal
    }
  } else {
    await preserveSingleTimestamp(inputPath, outputPath);
  }
}

export async function measureExactImageSize(
  inputPath,
  originalBytes,
  quality = IMAGE_DEFAULTS.defaultQuality,
  metadata = null
) {
  const meta = metadata || (await inspectImage(inputPath, originalBytes));
  const buf = await buildImagePipeline(inputPath, quality, meta).toBuffer();
  return Math.min(originalBytes, buf.length);
}
