import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/**
 * Copy source file access & modification timestamps to destination file.
 */
export async function preserveTimestamps(srcPath, destPath) {
  try {
    const stats = await fs.stat(srcPath);
    await fs.utimes(destPath, stats.atime, stats.mtime);
  } catch {
    // Non-fatal if OS/filesystem restricts utimes
  }
}

/**
 * Sanitize a filename to prevent path traversal while preserving extension.
 */
export function sanitizeFilename(name) {
  const base = path.basename(String(name || '')).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  return base || 'file';
}

export function isImageExtension(ext) {
  return /\.(jpe?g|png|webp)$/i.test(String(ext || ''));
}

export function isVideoExtension(ext) {
  return /\.(mp4|mov|mkv|avi)$/i.test(String(ext || ''));
}

export function isMediaExtension(ext) {
  return isImageExtension(ext) || isVideoExtension(ext);
}

/**
 * Detect whether a path originates inside OS temp / Windows AppData\Local\Temp
 * (commonly created by Windows Explorer when dragging from an MTP phone).
 */
export function isTempPath(filePath, tempDir) {
  if (!filePath || typeof filePath !== 'string') return false;
  const normalized = path.resolve(filePath).toLowerCase();
  const baseTemp = tempDir !== undefined ? tempDir : os.tmpdir();
  const normalizedTmp = path.resolve(baseTemp).toLowerCase();
  if (normalized.startsWith(normalizedTmp + path.sep) || normalized === normalizedTmp) {
    return true;
  }
  if (tempDir === undefined) {
    return /[\\/]appdata[\\/]local[\\/]temp([\\/]|$)/i.test(normalized);
  }
  return false;
}

/**
 * Safely single-quote a string for POSIX shell (Android sh / toybox).
 */
export function posixQuote(str) {
  return `'${String(str ?? '').replace(/'/g, "'\\''")}'`;
}

/**
 * Run an async worker over items with bounded concurrency, preserving result order.
 */
export async function runWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(concurrency || 4, items.length || 1));
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}
