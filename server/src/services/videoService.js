import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { preserveSingleTimestamp } from './timestampService.js';

const execFileAsync = promisify(execFile);

export const VIDEO_DEFAULTS = {
  defaultCrf: 22,
  minCrf: 18,
  maxCrf: 30,
  step: 2,
};

/**
 * Parse FFmpeg rational frame rate string (e.g. "60000/1001").
 */
export function parseFrameRate(rateStr) {
  if (!rateStr || typeof rateStr !== 'string') return 0;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Number((num / den).toFixed(2));
    }
    return 0;
  }
  const single = Number(rateStr);
  return Number.isFinite(single) && single > 0 ? Number(single.toFixed(2)) : 0;
}

export function isAlreadyCompressedVideo({ codec = '', encoder = '', formatEncoder = '' } = {}) {
  const combinedEnc = `${encoder} ${formatEncoder}`.toLowerCase();
  if (/lavc|lavf|libx264|libx265|x264|x265|handbrake|libsvtav1|ffmpeg/.test(combinedEnc)) {
    return true;
  }
  const c = String(codec).toLowerCase();
  return c === 'hevc' || c === 'h265' || c === 'av1';
}

export function shouldAbortEarly({
  progress = 0,
  currentOutBytes = 0,
  originalBytes = 0,
} = {}) {
  if (!Number.isFinite(currentOutBytes) || currentOutBytes <= 0) return { stop: false, reason: '' };
  if (!Number.isFinite(originalBytes) || originalBytes <= 0) return { stop: false, reason: '' };

  // Guaranteed larger: partial output already exceeds the entire original file.
  if (currentOutBytes >= originalBytes * 1.02) {
    return { stop: true, reason: 'Output already larger than original' };
  }

  // After 40% encoded, project final size; stop early if clearly heading >= 12% larger.
  if (progress >= 40 && progress < 100) {
    const projected = currentOutBytes / (progress / 100);
    if (projected >= originalBytes * 1.12) {
      return { stop: true, reason: 'On track to be larger than original' };
    }
  }

  return { stop: false, reason: '' };
}

// Read exact CRF embedded in x264/x265 SEI header options, if present.
export async function extractExactVideoCrf(filePath) {
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
    const maxBytes = 256 * 1024;
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return null;
    const text = buf.subarray(0, bytesRead).toString('latin1');
    // Match x264/x265 encoder option payload strictly so random binary bytes never false-match.
    const match =
      text.match(/x26[45][\x20-\x7e]{0,1200}?\bcrf=(\d+(?:\.\d+)?)\b/i) ||
      text.match(/\b(?:rc=crf|mbtree=\d)[\x20-\x7e]{0,400}?\bcrf=(\d+(?:\.\d+)?)\b/i);
    if (!match) return null;
    const val = Number(match[1]);
    return Number.isFinite(val) && val >= 0 && val <= 51 ? val : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export async function inspectVideo(filePath, { ffprobeBin = process.env.FFPROBE_BIN || 'ffprobe' } = {}) {
  let metadata = {
    duration: 0,
    width: 0,
    height: 0,
    bitRate: 0,
    fps: 0,
    codec: '',
    encoder: '',
    alreadyCompressed: false,
    previousSetting: null,
    hasAudio: false,
    audioCodec: '',
    audioBitRate: 0,
  };

  try {
    const [{ stdout }, seiCrf] = await Promise.all([
      execFileAsync(ffprobeBin, [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ]),
      extractExactVideoCrf(filePath),
    ]);
    const parsed = JSON.parse(stdout);
    const streams = parsed.streams || [];
    const videoStream = streams.find((s) => s.codec_type === 'video') || {};
    const audioStream = streams.find((s) => s.codec_type === 'audio') || null;
    const formatInfo = parsed.format || {};

    const codec = videoStream.codec_name || '';
    const encoder = videoStream.tags?.encoder || '';
    const formatEncoder = formatInfo.tags?.encoder || '';
    const fps =
      parseFrameRate(videoStream.avg_frame_rate) ||
      parseFrameRate(videoStream.r_frame_rate) ||
      0;

    metadata = {
      duration: Number(formatInfo.duration || videoStream.duration || 0),
      width: Number(videoStream.width || 0),
      height: Number(videoStream.height || 0),
      bitRate: Number(formatInfo.bit_rate || videoStream.bit_rate || 0),
      fps,
      codec,
      encoder: encoder || formatEncoder,
      alreadyCompressed: isAlreadyCompressedVideo({ codec, encoder, formatEncoder }) || seiCrf !== null,
      previousSetting: seiCrf,
      hasAudio: Boolean(audioStream),
      audioCodec: audioStream?.codec_name || '',
      audioBitRate: Number(audioStream?.bit_rate || 0),
    };
  } catch {
    // Fallback to zeroed metadata if ffprobe fails on an unusual container
  }

  return metadata;
}

export function estimateVideoSize(
  originalBytes,
  metadata = {},
  crf = VIDEO_DEFAULTS.defaultCrf
) {
  const c = Math.min(VIDEO_DEFAULTS.maxCrf, Math.max(VIDEO_DEFAULTS.minCrf, Number(crf) || 22));
  const { codec = '', bitRate = 0, fps = 0, encoder = '', previousSetting = null } = metadata;
  const already =
    metadata.alreadyCompressed !== undefined
      ? Boolean(metadata.alreadyCompressed)
      : isAlreadyCompressedVideo({ codec, encoder });

  // Exact match or even lower/equal CRF on already-compressed video -> ~0% reduction.
  if (already && previousSetting !== null && previousSetting !== undefined && c <= previousSetting) {
    return originalBytes;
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

// Sample 3x1s slices (20%, 50%, 80%) with 10-bit libx265, then add actual audio track bytes.
export async function measureSampledVideoSize(
  inputPath,
  originalBytes,
  crf = VIDEO_DEFAULTS.defaultCrf,
  metadata = {},
  { ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg' } = {}
) {
  const duration = Number(metadata?.duration || 0);
  if (duration <= 0) {
    return {
      estimatedBytes: estimateVideoSize(originalBytes, metadata, crf),
      sampled: false,
      anchorCrf: crf,
    };
  }

  const c = Math.min(VIDEO_DEFAULTS.maxCrf, Math.max(VIDEO_DEFAULTS.minCrf, Math.round(crf)));
  const sliceLen = 1;
  const starts =
    duration <= 4
      ? [Math.max(0, duration * 0.25)]
      : [duration * 0.2, duration * 0.5, duration * 0.8];
  const actualSliceLen = Math.min(sliceLen, Math.max(0.5, duration));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mp-sample-'));
  let sampledVideoBytes = 0;
  let sampledSeconds = 0;

  try {
    for (let i = 0; i < starts.length; i++) {
      const slicePath = path.join(tmpDir, `s${i}.mp4`);
      await execFileAsync(ffmpegBin, [
        '-y',
        '-loglevel', 'error',
        '-ss', starts[i].toFixed(2),
        '-i', inputPath,
        '-t', actualSliceLen.toFixed(2),
        '-an',
        '-c:v', 'libx265',
        '-preset', 'medium', // closely tracks slow (~within 2-4%) at 3x the sampling speed
        '-crf', String(c),
        '-pix_fmt', 'yuv420p10le',
        slicePath,
      ], { windowsHide: true, timeout: 60_000 });
      const st = await fs.stat(slicePath);
      sampledVideoBytes += st.size;
      sampledSeconds += actualSliceLen;
    }

    if (sampledSeconds <= 0) {
      return {
        estimatedBytes: estimateVideoSize(originalBytes, metadata, crf),
        sampled: false,
        anchorCrf: c,
      };
    }

    // Account for actual audio track bitrate (copied if <=135k AAC, else 128k AAC)
    let audioBytes = 0;
    if (metadata?.hasAudio) {
      const ab = Number(metadata.audioBitRate || 0);
      const effectiveAudioBps =
        String(metadata.audioCodec || '').toLowerCase() === 'aac' && ab > 0 && ab <= 135_000
          ? ab
          : 128_000;
      audioBytes = Math.round((effectiveAudioBps * duration) / 8);
    }

    // Account for ~3% container overhead + small medium->slow efficiency factor (0.97)
    const videoEstimate = (sampledVideoBytes / sampledSeconds) * duration * 0.97;
    const rawTotal = Math.round((videoEstimate + audioBytes) * 1.02);

    return {
      estimatedBytes: Math.max(Math.round(originalBytes * 0.05), Math.min(originalBytes, rawTotal)),
      sampled: true,
      anchorCrf: c,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function resolveAudioArgs(metadata = {}) {
  if (metadata && metadata.hasAudio === false && !metadata.audioCodec) {
    if (metadata.duration > 0 || metadata.width > 0) return ['-an'];
  }
  const ac = String(metadata?.audioCodec || '').toLowerCase();
  const ab = Number(metadata?.audioBitRate || 0);
  if (ac === 'aac' && ab > 0 && ab <= 135_000) {
    return ['-c:a', 'copy'];
  }
  return ['-c:a', 'aac', '-b:a', '128k'];
}

export function buildVideoFfmpegArgs(inputPath, outputPath, crf, metadata = {}) {
  const c = Math.min(VIDEO_DEFAULTS.maxCrf, Math.max(VIDEO_DEFAULTS.minCrf, Math.round(crf)));
  const ext = path.extname(outputPath).toLowerCase();
  const isMp4OrMov = ext === '.mp4' || ext === '.mov';
  const audioArgs = resolveAudioArgs(metadata);

  return [
    '-y',
    '-loglevel', 'error',
    '-i', inputPath,
    '-map_metadata', '0',
    '-c:v', 'libx265',
    '-preset', 'slow',
    '-crf', String(c),
    '-pix_fmt', 'yuv420p10le',
    ...(isMp4OrMov ? ['-tag:v', 'hvc1', '-movflags', '+faststart+use_metadata_tags'] : []),
    ...audioArgs,
    '-progress', 'pipe:1',
    outputPath,
  ];
}

export function compressVideo(
  inputPath,
  outputPath,
  crf = VIDEO_DEFAULTS.defaultCrf,
  durationSec = 0,
  onProgress = () => {},
  signal = null,
  metadata = {},
  originalBytes = 0,
  { ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg' } = {}
) {
  const startTime = Date.now();
  const args = buildVideoFfmpegArgs(inputPath, outputPath, crf, metadata);

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Cancelled by user');
      err.code = 'ABORTED';
      return reject(err);
    }

    const proc = spawn(ffmpegBin, args);
    let stderrBuf = '';
    let stdoutBuf = '';
    let aborted = false;
    let earlyStopReason = '';
    let lastPercent = 0;
    let lastOutBytes = 0;

    const killProc = () => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      aborted = true;
      killProc();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      let updated = false;
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const outUs = Number(line.split('=')[1] || 0);
          if (Number.isFinite(outUs) && outUs > 0 && durationSec > 0) {
            const outSec = outUs / 1_000_000;
            lastPercent = Math.min(99, Math.max(1, Math.round((outSec / durationSec) * 100)));
            updated = true;
          }
        } else if (line.startsWith('total_size=')) {
          const sz = Number(line.split('=')[1]);
          if (Number.isFinite(sz) && sz > 0) {
            lastOutBytes = sz;
            updated = true;
          }
        }
      }

      if (updated && !earlyStopReason && !aborted) {
        onProgress({
          percent: lastPercent || 1,
          elapsedMs: Date.now() - startTime,
          currentOutBytes: lastOutBytes,
        });

        const check = shouldAbortEarly({
          progress: lastPercent,
          currentOutBytes: lastOutBytes,
          originalBytes,
        });
        if (check.stop) {
          earlyStopReason = check.reason;
          killProc();
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    proc.on('error', (err) => {
      cleanup();
      reject(err);
    });

    proc.on('close', async (code) => {
      cleanup();
      if (earlyStopReason) {
        return resolve({ stoppedEarly: true, reason: earlyStopReason });
      }
      if (aborted || signal?.aborted) {
        const err = new Error('Cancelled by user');
        err.code = 'ABORTED';
        return reject(err);
      }
      if (code !== 0) {
        return reject(new Error(stderrBuf.trim() || `ffmpeg exited with code ${code}`));
      }
      await preserveSingleTimestamp(inputPath, outputPath);
      onProgress({ percent: 100, elapsedMs: Date.now() - startTime, currentOutBytes: lastOutBytes });
      resolve({ stoppedEarly: false, reason: '' });
    });
  });
}
