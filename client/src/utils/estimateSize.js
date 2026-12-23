export const IMAGE_BOUNDS = { defaultVal: 75, min: 50, max: 95, step: 5 };
export const VIDEO_BOUNDS = { defaultVal: 22, min: 18, max: 30, step: 2 };

export function isAlreadyCompressedVideoMeta(metadata = {}) {
  if (metadata.alreadyCompressed !== undefined) return Boolean(metadata.alreadyCompressed);
  const enc = String(metadata.encoder || '').toLowerCase();
  if (/lavc|lavf|libx264|libx265|x264|x265|handbrake|libsvtav1|ffmpeg/.test(enc)) return true;
  const c = String(metadata.codec || '').toLowerCase();
  return c === 'hevc' || c === 'h265' || c === 'av1';
}

export function estimateImageSize(
  originalBytes,
  metadata = {},
  quality = IMAGE_BOUNDS.defaultVal,
  anchor = null
) {
  const q = Math.min(IMAGE_BOUNDS.max, Math.max(IMAGE_BOUNDS.min, Number(quality) || 75));
  const {
    width = 0,
    height = 0,
    format = '',
    hasAlpha = false,
    alreadyCompressed = false,
    previousSetting = null,
  } = metadata;

  // Same or higher quality than known previous setting -> ~0% savings (Never-Grow Guard keeps original)
  if (previousSetting !== null && previousSetting !== undefined && q >= previousSetting) {
    return originalBytes;
  }

  // Scale smoothly from a real measured anchor if available
  if (anchor && anchor.bytes > 0 && anchor.setting > 0) {
    if (Math.round(anchor.setting) === Math.round(q)) return Math.min(originalBytes, anchor.bytes);
    const scaled = Math.round(anchor.bytes * Math.exp(0.032 * (q - anchor.setting)));
    return Math.max(1024, Math.min(originalBytes, scaled));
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

export function estimateVideoSize(
  originalBytes,
  metadata = {},
  crf = VIDEO_BOUNDS.defaultVal,
  anchor = null
) {
  const c = Math.min(VIDEO_BOUNDS.max, Math.max(VIDEO_BOUNDS.min, Number(crf) || 22));
  const { codec = '', bitRate = 0, fps = 0, previousSetting = null } = metadata;
  const already = isAlreadyCompressedVideoMeta(metadata);

  // Equal or lower CRF on already-compressed video -> ~0% reduction
  if (already && previousSetting !== null && previousSetting !== undefined && c <= previousSetting) {
    return originalBytes;
  }

  // Scale smoothly from a real 3x1s measured sample anchor if available
  if (anchor && anchor.bytes > 0 && anchor.setting > 0) {
    if (Math.round(anchor.setting) === Math.round(c)) return Math.min(originalBytes, anchor.bytes);
    const slope = already ? 10 : 7.5;
    const scaled = Math.round(anchor.bytes * Math.pow(2, (anchor.setting - c) / slope));
    return Math.max(Math.round(originalBytes * 0.05), Math.min(originalBytes, scaled));
  }

  let estimated;
  if (already) {
    const refCrf = previousSetting !== null && previousSetting !== undefined ? previousSetting : 28;
    const crfShift = Math.pow(2, (refCrf - c) / 10);
    const fpsFactor = fps >= 50 ? 1.03 : 0.97;
    const base = previousSetting !== null && previousSetting !== undefined
      ? 1.0
      : String(codec).toLowerCase() === 'hevc' || String(codec).toLowerCase() === 'h265' ? 1.06 : 0.99;
    estimated = Math.round(originalBytes * base * crfShift * fpsFactor);
  } else {
    let baseRatioAt22 = 0.46;
    if (bitRate > 20_000_000) baseRatioAt22 = 0.28;
    else if (bitRate > 12_000_000) baseRatioAt22 = 0.36;
    const fpsBoost = fps >= 50 ? 1.15 : 1.0;
    const crfFactor = Math.pow(2, (22 - c) / 7.5);
    estimated = Math.round(originalBytes * baseRatioAt22 * fpsBoost * crfFactor);
  }

  return Math.max(
    Math.round(originalBytes * 0.08),
    Math.min(originalBytes, estimated)
  );
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  if (i === 0) return `${Math.round(value)} B`;
  return `${value >= 100 ? value.toFixed(1) : value.toFixed(2)} ${units[i]}`;
}

export function formatDuration(ms) {
  if (!ms || ms < 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function calcSavedPercent(originalBytes, targetBytes) {
  if (!originalBytes || originalBytes <= 0) return 0;
  return Number((((originalBytes - targetBytes) / originalBytes) * 100).toFixed(1));
}
