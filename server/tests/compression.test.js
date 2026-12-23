import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  IMAGE_DEFAULTS,
  getImageConcurrency,
  estimateImageSize,
  measureExactImageSize,
  compressImage,
  inspectImage,
} from '../src/services/imageService.js';
import {
  VIDEO_DEFAULTS,
  parseFrameRate,
  isAlreadyCompressedVideo,
  shouldAbortEarly,
  extractExactVideoCrf,
  estimateVideoSize,
  measureSampledVideoSize,
  resolveAudioArgs,
  buildVideoFfmpegArgs,
  compressVideo,
  inspectVideo,
} from '../src/services/videoService.js';

const execFileAsync = promisify(execFile);

test('getImageConcurrency boosts CPU utilization safely within RAM bounds', () => {
  assert.equal(getImageConcurrency({ cpuCount: 12, freeMemBytes: 6 * 1024 ** 3 }), 10);
  assert.equal(getImageConcurrency({ cpuCount: 12, freeMemBytes: 900 * 1024 ** 2 }), 7);
  assert.equal(getImageConcurrency({ cpuCount: 4, freeMemBytes: 4 * 1024 ** 3 }), 3);
});

test('parseFrameRate handles rationals, decimals, zero, and malformed strings', () => {
  assert.equal(parseFrameRate('60000/1001'), 59.94);
  assert.equal(parseFrameRate('30/1'), 30);
  assert.equal(parseFrameRate('0/0'), 0);
  assert.equal(parseFrameRate(''), 0);
  assert.equal(parseFrameRate('bad'), 0);
});

test('isAlreadyCompressedVideo flags FFmpeg/x264/x265/HEVC/AV1 and leaves raw phone H.264', () => {
  assert.equal(isAlreadyCompressedVideo({ codec: 'h264', encoder: 'Lavc62.11.100 libx264' }), true);
  assert.equal(isAlreadyCompressedVideo({ codec: 'h264', formatEncoder: 'Lavf62.3.100' }), true);
  assert.equal(isAlreadyCompressedVideo({ codec: 'hevc', encoder: '' }), true);
  assert.equal(isAlreadyCompressedVideo({ codec: 'av1', encoder: '' }), true);
  assert.equal(isAlreadyCompressedVideo({ codec: 'h264', encoder: 'VideoHandle' }), false);
});

test('shouldAbortEarly stops when partial output exceeds original or projects >= 12% larger', () => {
  assert.equal(shouldAbortEarly({ progress: 10, currentOutBytes: 0, originalBytes: 1000 }).stop, false);
  // Partial file already larger than whole original -> stop immediately!
  assert.equal(shouldAbortEarly({ progress: 25, currentOutBytes: 1050, originalBytes: 1000 }).stop, true);
  // Too early (< 40%) for projection -> keep running
  assert.equal(shouldAbortEarly({ progress: 20, currentOutBytes: 260, originalBytes: 1000 }).stop, false);
  // At 50%, 600 bytes projects to 1200 bytes (+20%) -> stop early!
  assert.equal(shouldAbortEarly({ progress: 50, currentOutBytes: 600, originalBytes: 1000 }).stop, true);
  // At 50%, 400 bytes projects to 800 bytes (-20%) -> keep running!
  assert.equal(shouldAbortEarly({ progress: 50, currentOutBytes: 400, originalBytes: 1000 }).stop, false);
});

test('estimateImageSize scales monotonically (50..95, step 5) and accounts for alreadyCompressed', () => {
  assert.equal(IMAGE_DEFAULTS.step, 5);
  assert.equal(IMAGE_DEFAULTS.minQuality, 50);
  const originalBytes = 2_000_000;
  const meta = { width: 1920, height: 1080, format: 'png' };

  const q50 = estimateImageSize(originalBytes, meta, 50);
  const q75 = estimateImageSize(originalBytes, meta, IMAGE_DEFAULTS.defaultQuality);
  const q95 = estimateImageSize(originalBytes, meta, 95);
  assert.ok(q50 < q75 && q75 < q95 && q95 <= originalBytes);

  const already = estimateImageSize(originalBytes, { width: 4000, height: 3000, format: 'jpeg', alreadyCompressed: true }, 75);
  assert.ok(already > originalBytes * 0.75);

  // Same or higher quality than known previousSetting returns originalBytes (~0% savings)
  assert.equal(
    estimateImageSize(216_000, { width: 1080, height: 1920, format: 'jpeg', previousSetting: 55 }, 55),
    216_000
  );
  assert.equal(
    estimateImageSize(216_000, { width: 4080, height: 3060, format: 'jpeg', alreadyCompressed: true, previousSetting: 55 }, 75),
    216_000
  );
  assert.ok(
    estimateImageSize(216_000, { width: 4080, height: 3060, format: 'jpeg', alreadyCompressed: true, previousSetting: 55 }, 50) < 216_000
  );
});

test('estimateVideoSize accurately predicts minimal savings for pre-compressed 60fps libx264 footage', () => {
  const originalBytes = 6_289_043; // VID20231022132500.mp4 real size (6.00 MB)
  const preEncodedMeta = {
    codec: 'h264',
    encoder: 'Lavc62.11.100 libx264',
    alreadyCompressed: true,
    fps: 59.94,
    bitRate: 7_000_000,
  };
  const est28 = estimateVideoSize(originalBytes, preEncodedMeta, 28);
  const est30 = estimateVideoSize(originalBytes, preEncodedMeta, 30);
  assert.ok(est28 >= originalBytes * 0.95, `expected near original at CRF 28, got ${est28}`);
  assert.ok(est30 >= originalBytes * 0.80 && est30 <= originalBytes, `expected realistic CRF 30 estimate, got ${est30}`);

  // When exact previousSetting is CRF 30, CRF 28/30 short-circuit to originalBytes
  const knownMeta = { ...preEncodedMeta, previousSetting: 30 };
  assert.equal(estimateVideoSize(originalBytes, knownMeta, 28), originalBytes);
  assert.equal(estimateVideoSize(originalBytes, knownMeta, 30), originalBytes);

  const rawMeta = { codec: 'h264', alreadyCompressed: false, fps: 30, bitRate: 18_000_000 };
  const raw18 = estimateVideoSize(20_000_000, rawMeta, 18);
  const raw22 = estimateVideoSize(20_000_000, rawMeta, VIDEO_DEFAULTS.defaultCrf);
  const raw30 = estimateVideoSize(20_000_000, rawMeta, 30);
  assert.ok(raw18 > raw22 && raw22 > raw30 && raw18 <= 20_000_000);
});

test('resolveAudioArgs copies compact AAC, strips missing audio, and re-encodes bloated audio', () => {
  assert.deepEqual(resolveAudioArgs({ hasAudio: false, audioCodec: '', duration: 10 }), ['-an']);
  assert.deepEqual(resolveAudioArgs({ hasAudio: false, duration: 10 }), ['-an']);
  assert.deepEqual(resolveAudioArgs({ hasAudio: true, audioCodec: 'aac', audioBitRate: 96_000 }), ['-c:a', 'copy']);
  assert.deepEqual(resolveAudioArgs({ hasAudio: true, audioCodec: 'aac', audioBitRate: 256_000 }), ['-c:a', 'aac', '-b:a', '128k']);
});

test('buildVideoFfmpegArgs uses 10-bit HEVC with metadata tags and smart audio', () => {
  const mp4Args = buildVideoFfmpegArgs('in.mov', 'out.mp4', 22, { hasAudio: true, audioCodec: 'aac', audioBitRate: 96_000 });
  assert.ok(mp4Args.includes('-map_metadata'));
  assert.ok(mp4Args.includes('+faststart+use_metadata_tags'));
  assert.ok(mp4Args.includes('hvc1'));
  assert.ok(mp4Args.includes('yuv420p10le'));
  assert.ok(mp4Args.includes('copy'));

  const mkvArgs = buildVideoFfmpegArgs('in.mkv', 'out.mkv', 24);
  assert.ok(!mkvArgs.includes('hvc1'));
  assert.ok(mkvArgs.includes('libx265'));
});

test('compressVideo honors pre-aborted AbortSignal', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => compressVideo('missing.mp4', 'out.mp4', 22, 1, () => {}, ac.signal),
    { code: 'ABORTED' }
  );
});

test('compressImage compresses opaque PNG to MozJPEG and preserves alpha PNG', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-img-'));
  const opaqueIn = path.join(tmpDir, 'opaque.png');
  const opaqueOut = path.join(tmpDir, 'opaque.jpg');
  const alphaIn = path.join(tmpDir, 'alpha.png');
  const alphaOut = path.join(tmpDir, 'alpha-out.png');

  try {
    await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 80, g: 140, b: 220 } },
    })
      .png()
      .toFile(opaqueIn);
    const meta = await inspectImage(opaqueIn);
    await compressImage(opaqueIn, opaqueOut, 75, meta);
    const outStats = await fs.stat(opaqueOut);
    assert.equal((await inspectImage(opaqueOut)).format, 'jpeg');

    // Exact in-memory measurement matches actual compressed output size exactly
    const measured = await measureExactImageSize(opaqueIn, (await fs.stat(opaqueIn)).size, 75, meta);
    assert.equal(measured, Math.min((await fs.stat(opaqueIn)).size, outStats.size));

    await sharp({
      create: { width: 120, height: 120, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } },
    })
      .png()
      .toFile(alphaIn);
    const alphaMeta = await inspectImage(alphaIn);
    assert.equal(alphaMeta.hasAlpha, true);
    await compressImage(alphaIn, alphaOut, 75, alphaMeta);
    const alphaOutMeta = await inspectImage(alphaOut);
    assert.equal(alphaOutMeta.format, 'png');
    assert.equal(alphaOutMeta.hasAlpha, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('compressVideo encodes MP4 to 10-bit HEVC and extractExactVideoCrf reads exact SEI CRF', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-vid-'));
  const inputPath = path.join(tmpDir, 'sample.mp4');
  const outputPath = path.join(tmpDir, 'compressed.mp4');
  const junkPath = path.join(tmpDir, 'junk.mp4');

  try {
    await fs.writeFile(junkPath, Buffer.from('not a video crf=99 random'));
    assert.equal(await extractExactVideoCrf(junkPath), null);

    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc=duration=1:size=320x240:rate=24',
      '-c:v', 'libx264',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      inputPath,
    ]);

    const meta = await inspectVideo(inputPath);
    assert.equal(meta.width, 320);
    assert.equal(meta.fps, 24);
    assert.equal(meta.alreadyCompressed, true);
    assert.equal(meta.previousSetting, 24);

    let lastPercent = 0;
    const outcome = await compressVideo(inputPath, outputPath, 22, meta.duration, ({ percent }) => {
      lastPercent = percent;
    }, null, meta, 0);

    assert.equal(outcome.stoppedEarly, false);
    const outMeta = await inspectVideo(outputPath);
    assert.equal(outMeta.codec, 'hevc');
    assert.equal(outMeta.previousSetting, 22);
    assert.equal(lastPercent, 100);

    // Generic 3x1s video sampling works on real MP4
    const sampled = await measureSampledVideoSize(inputPath, (await fs.stat(inputPath)).size, 24, meta);
    assert.equal(sampled.sampled, true);
    assert.ok(sampled.estimatedBytes > 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
