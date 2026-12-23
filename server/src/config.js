import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

function parsePositiveInt(raw, fallback, min = 1, max = 1000) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function defaultTarBin() {
  if (process.platform !== 'win32') return 'tar';
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  return path.join(sysRoot, 'System32', 'tar.exe');
}

function resolveOptionalPath(raw, fallback) {
  const val = String(raw || '').trim();
  return val ? path.resolve(val) : fallback;
}

export function getConfig() {
  const stagingRoot = resolveOptionalPath(
    process.env.STAGING_ROOT,
    path.join(os.homedir(), 'Documents', 'Compressor')
  );
  const outputRoot = resolveOptionalPath(
    process.env.OUTPUT_ROOT,
    path.join(stagingRoot, 'Compressed Files')
  );
  const historyFile = resolveOptionalPath(
    process.env.HISTORY_FILE,
    path.join(SERVER_ROOT, 'data', 'history.json')
  );
  const thumbnailsDir = resolveOptionalPath(
    process.env.THUMBNAILS_DIR,
    path.join(SERVER_ROOT, 'thumbnails')
  );

  return {
    host: String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1',
    port: Number(process.env.PORT) || 5000,
    corsOrigin: String(process.env.CORS_ORIGIN || '').trim(),
    stagingRoot,
    outputRoot,
    historyFile,
    thumbnailsDir,
    clientDistDir: path.join(PROJECT_ROOT, 'client', 'dist'),
    maxHistoryJobs: parsePositiveInt(process.env.MAX_HISTORY_JOBS, 100, 10, 1000),
    inspectConcurrency: parsePositiveInt(process.env.INSPECT_CONCURRENCY, 6, 1, 16),
    imageMaxConcurrency: parsePositiveInt(process.env.IMAGE_MAX_CONCURRENCY, 10, 2, 32),
    imageDefaultQuality: parsePositiveInt(process.env.IMAGE_DEFAULT_QUALITY, 75, 50, 95),
    videoDefaultCrf: parsePositiveInt(process.env.VIDEO_DEFAULT_CRF, 22, 18, 30),
    adbBin: String(process.env.ADB_BIN || 'adb').trim() || 'adb',
    tarBin: String(process.env.TAR_BIN || '').trim() || defaultTarBin(),
    ffmpegBin: String(process.env.FFMPEG_BIN || 'ffmpeg').trim() || 'ffmpeg',
    ffprobeBin: String(process.env.FFPROBE_BIN || 'ffprobe').trim() || 'ffprobe',
  };
}
