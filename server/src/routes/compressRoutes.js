import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { HistoryStore } from '../services/historyStore.js';
import { computeAnalytics } from '../services/analyticsService.js';
import {
  IMAGE_DEFAULTS,
  getImageConcurrency,
  inspectImage,
  estimateImageSize,
  measureExactImageSize,
  compressImage,
} from '../services/imageService.js';
import {
  VIDEO_DEFAULTS,
  inspectVideo,
  estimateVideoSize,
  measureSampledVideoSize,
  compressVideo,
} from '../services/videoService.js';
import {
  generateImageThumbnail,
  generateVideoThumbnail,
} from '../services/thumbnailService.js';
import { preserveTimestampsBatch } from '../services/timestampService.js';
import {
  detectAdb,
  listDevices,
  listDirectory,
  pullRemotePaths,
} from '../services/adbService.js';
import { executeCopyBack } from '../services/copyBackService.js';
import { addSseClient, emitJobEvent } from '../services/sseManager.js';
import {
  isImageExtension,
  isVideoExtension,
  isTempPath,
  runWithConcurrency,
} from '../utils/formatters.js';

export const DEFAULT_STAGING_ROOT = path.join(os.homedir(), 'Documents', 'Compressor');
export const DEFAULT_OUTPUT_ROOT = path.join(DEFAULT_STAGING_ROOT, 'Compressed Files');

const CHUNK_SIZE = 12;

export function createCompressRouter({
  thumbnailsDir,
  historyFile,
  stagingRoot = DEFAULT_STAGING_ROOT,
  outputRoot = DEFAULT_OUTPUT_ROOT,
  tempDir,
  maxHistoryJobs = 100,
  inspectConcurrency = 6,
  imageMaxConcurrency = 10,
  defaultImageQuality = IMAGE_DEFAULTS.defaultQuality,
  defaultVideoCrf = VIDEO_DEFAULTS.defaultCrf,
  ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg',
  ffprobeBin = process.env.FFPROBE_BIN || 'ffprobe',
  adbDeps = {},
  copyBackDeps = {},
}) {
  const router = express.Router();
  const stagedFiles = new Map();
  const activeControllers = new Map();
  const historyStore = new HistoryStore(historyFile, { maxJobs: maxHistoryJobs });
  const effectiveAdbDeps = {
    reservedOutputName: path.basename(outputRoot),
    ...adbDeps,
  };
  const currentImageConcurrency = () => getImageConcurrency({ maxConcurrency: imageMaxConcurrency });

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      storage: 'local-json',
      stagingRoot,
      outputRoot,
      imageConcurrency: currentImageConcurrency(),
      defaults: {
        imageQuality: defaultImageQuality,
        videoCrf: defaultVideoCrf,
      },
      maxHistoryJobs,
    });
  });

  function serializeStaged(r) {
    return {
      fileId: r.fileId,
      originalName: r.originalName,
      sourcePath: r.sourcePath,
      relativePath: r.relativePath,
      mediaType: r.mediaType,
      origin: r.origin,
      adbSerial: r.adbSerial || '',
      remoteSourcePath: r.remoteSourcePath || '',
      originalBytes: r.originalBytes,
      metadata: r.metadata,
      thumbUrl: r.thumbUrl,
      mediaUrl: r.mediaUrl,
      settingValue: r.settingValue,
      expectedBytes: r.expectedBytes,
      outputPath: r.outputPath || '',
      modifiedAt: r.modifiedAt || 0,
    };
  }

  /**
   * Discover all supported media files from a mix of file & directory paths.
   */
  async function discoverEntries(inputPaths) {
    const discovered = [];
    for (const rawPath of inputPaths) {
      if (!rawPath || typeof rawPath !== 'string') continue;
      const resolved = path.resolve(rawPath.trim());
      let stat;
      try {
        stat = await fs.stat(resolved);
      } catch {
        continue;
      }

      if (stat.isFile()) {
        const ext = path.extname(resolved);
        const base = path.basename(resolved);
        if ((isImageExtension(ext) || isVideoExtension(ext)) && !base.startsWith('._')) {
          discovered.push({
            fullPath: resolved,
            relativePath: base,
          });
        }
      } else if (stat.isDirectory()) {
        const folderName = path.basename(resolved);
        const walk = async (currentDir) => {
          let entries;
          try {
            entries = await fs.readdir(currentDir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const entry of entries) {
            const childPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
              // Avoid recursing into our own Compressed Files folder or temp ADB pull staging dirs
              if (
                path.resolve(childPath).toLowerCase() === path.resolve(outputRoot).toLowerCase() ||
                entry.name.startsWith('.mp-pull-') ||
                entry.name.startsWith('.press-pull-')
              ) {
                continue;
              }
              await walk(childPath);
            } else if (entry.isFile()) {
              const ext = path.extname(entry.name);
              if ((isImageExtension(ext) || isVideoExtension(ext)) && !entry.name.startsWith('._')) {
                const relInside = path.relative(resolved, childPath);
                discovered.push({
                  fullPath: childPath,
                  relativePath: path.join(folderName, relInside),
                });
              }
            }
          }
        };
        await walk(resolved);
      }
    }
    return discovered;
  }

  /**
   * Copy an MTP/Temp file into stagingRoot preserving exact relative path & timestamps.
   */
  async function stageTempFile(entry) {
    const destPath = path.join(stagingRoot, entry.relativePath);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.copyFile(entry.fullPath, destPath);
    return { srcPath: entry.fullPath, destPath };
  }

  async function buildHistoryLookup() {
    const jobs = await historyStore.getAll(100);
    const entries = [];
    for (const job of jobs) {
      for (const f of job.files || []) {
        if (f.status !== 'completed' || f.keptOriginal || !f.compressedBytes) continue;
        if (typeof f.settingValue !== 'number') continue;
        entries.push({
          mediaType: f.mediaType,
          compressedBytes: f.compressedBytes,
          settingValue: f.settingValue,
          outputBase: path.basename(f.outputPath || f.originalName || '').toLowerCase(),
          sourcePath: String(f.sourcePath || '').toLowerCase(),
        });
      }
    }
    return entries;
  }

  function findExactHistorySetting(lookup, filePath, fileBytes, mediaType) {
    const base = path.basename(filePath).toLowerCase();
    const normPath = filePath.toLowerCase();
    for (const e of lookup) {
      if (e.mediaType !== mediaType || e.compressedBytes !== fileBytes) continue;
      if (e.outputBase === base || e.sourcePath === normPath) {
        return e.settingValue;
      }
    }
    return null;
  }

  /**
   * Inspect a list of discovered entries with bounded parallel 96x96 thumbnail generation.
   */
  async function inspectDiscoveredEntries(discovered, { onChunk = () => {}, originOverride = null, adbSerial = '' } = {}) {
    const historyLookup = await buildHistoryLookup();
    const existingByPath = new Map();
    for (const item of stagedFiles.values()) {
      existingByPath.set(item.sourcePath.toLowerCase(), item);
      if (item.originalTempPath) {
        existingByPath.set(item.originalTempPath.toLowerCase(), item);
      }
    }

    // Deduplicate input paths before parallel workers run so two workers never race on the same file.
    const seenInputPaths = new Set();
    const uniqueDiscovered = [];
    for (const entry of discovered) {
      const k = entry.fullPath.toLowerCase();
      if (seenInputPaths.has(k)) continue;
      seenInputPaths.add(k);
      uniqueDiscovered.push(entry);
    }

    const tempCopyPairs = [];
    const results = [];
    const skipped = [];
    let chunkBuf = [];
    let processedCount = 0;

    // Sequential dedupe key check + parallel metadata/thumbnail processing
    await runWithConcurrency(uniqueDiscovered, inspectConcurrency, async (entry) => {
      const key = entry.fullPath.toLowerCase();
      if (existingByPath.has(key)) {
        const existing = existingByPath.get(key);
        results.push(serializeStaged(existing));
        processedCount++;
        return;
      }

      let workingPath = entry.fullPath;
      let origin = originOverride || (isTempPath(entry.fullPath, tempDir) ? 'mtp-temp' : 'pc');
      let originalTempPath = '';

      let stats;
      try {
        stats = await fs.stat(entry.fullPath);
      } catch (err) {
        skipped.push({ path: entry.fullPath, reason: err.message });
        processedCount++;
        return;
      }

      if (stats.size === 0) {
        skipped.push({ path: entry.fullPath, reason: 'Empty file (0 bytes)' });
        processedCount++;
        return;
      }

      // Stage MTP/Temp Explorer drops into stagingRoot
      if (origin === 'mtp-temp') {
        try {
          const pair = await stageTempFile(entry);
          originalTempPath = entry.fullPath;
          workingPath = pair.destPath;
          tempCopyPairs.push(pair);
        } catch (err) {
          skipped.push({ path: entry.fullPath, reason: `Temp copy failed: ${err.message}` });
          processedCount++;
          return;
        }
      }

      const ext = path.extname(workingPath);
      const mediaType = isImageExtension(ext) ? 'image' : 'video';
      const fileId = crypto.randomUUID();

      let metadata = {};
      let thumbUrl = '';

      try {
        if (mediaType === 'image') {
          metadata = await inspectImage(workingPath, stats.size);
          const thumb = await generateImageThumbnail(workingPath, thumbnailsDir, stats);
          thumbUrl = thumb.thumbUrl;
        } else {
          metadata = await inspectVideo(workingPath, { ffprobeBin });
          const thumb = await generateVideoThumbnail(workingPath, thumbnailsDir, metadata.duration, stats, ffmpegBin);
          thumbUrl = thumb.thumbUrl;
        }
      } catch (err) {
        skipped.push({ path: entry.fullPath, reason: err.message });
        processedCount++;
        return;
      }

      // Attach exact previous setting if matched in local history OR exact video SEI header; otherwise leave null.
      const historySetting = findExactHistorySetting(historyLookup, entry.fullPath, stats.size, mediaType);
      if (historySetting !== null) {
        metadata.previousSetting = historySetting;
        metadata.alreadyCompressed = true;
      } else if (metadata.previousSetting === undefined) {
        metadata.previousSetting = null;
      }

      const settingValue =
        mediaType === 'image' ? defaultImageQuality : defaultVideoCrf;
      const expectedBytes =
        mediaType === 'image'
          ? estimateImageSize(stats.size, metadata, settingValue)
          : estimateVideoSize(stats.size, metadata, settingValue);

      const record = {
        fileId,
        originalName: path.basename(workingPath),
        sourcePath: workingPath,
        originalTempPath,
        relativePath: entry.relativePath,
        mediaType,
        origin,
        adbSerial: adbSerial || '',
        remoteSourcePath: entry.remoteSourcePath || '',
        originalBytes: stats.size,
        metadata,
        thumbUrl,
        mediaUrl: `/api/media/${fileId}`,
        settingValue,
        expectedBytes,
        outputPath: '',
        modifiedAt: stats.mtimeMs || 0,
      };

      stagedFiles.set(fileId, record);
      existingByPath.set(key, record);
      existingByPath.set(workingPath.toLowerCase(), record);

      const serialized = serializeStaged(record);
      results.push(serialized);
      chunkBuf.push(serialized);
      processedCount++;

      if (chunkBuf.length >= CHUNK_SIZE) {
        const flush = chunkBuf;
        chunkBuf = [];
        onChunk({ files: flush, processed: processedCount, total: uniqueDiscovered.length });
      }
    });

    if (chunkBuf.length > 0) {
      onChunk({ files: chunkBuf, processed: processedCount, total: uniqueDiscovered.length });
    }

    // Batch-apply Windows CreationTime + LastWriteTime for all copied Temp/MTP files
    if (tempCopyPairs.length > 0) {
      await preserveTimestampsBatch(tempCopyPairs);
    }

    return { files: results, skipped, stagedCount: tempCopyPairs.length };
  }

  // Synchronous JSON inspection endpoint (fast for small batches & tests)
  router.post('/inspect-paths', async (req, res) => {
    try {
      const inputPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
      if (inputPaths.length === 0) {
        return res.status(400).json({ error: 'No paths provided' });
      }
      const discovered = await discoverEntries(inputPaths);
      const { files, skipped, stagedCount } = await inspectDiscoveredEntries(discovered);
      res.json({ files, skipped, stagedCount, stagingRoot, outputRoot });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to inspect local paths' });
    }
  });

  // Streaming chunked inspection endpoint for huge folders (96-5,000+ files)
  router.post('/inspect-stream', async (req, res) => {
    try {
      const inputPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
      if (inputPaths.length === 0) {
        return res.status(400).json({ error: 'No paths provided' });
      }
      const inspectId = crypto.randomUUID();
      res.json({ inspectId, stagingRoot, outputRoot });

      // Slight yield so client can connect EventSource before first chunk emits
      setImmediate(async () => {
        try {
          const discovered = await discoverEntries(inputPaths);
          emitJobEvent(inspectId, 'inspect-start', { total: discovered.length });
          const { skipped, stagedCount } = await inspectDiscoveredEntries(discovered, {
            onChunk: (payload) => emitJobEvent(inspectId, 'inspect-chunk', payload),
          });
          emitJobEvent(inspectId, 'inspect-complete', {
            total: discovered.length,
            skipped,
            stagedCount,
            stagingRoot,
            outputRoot,
          });
        } catch (err) {
          emitJobEvent(inspectId, 'inspect-error', { error: err.message || 'Inspection failed' });
        }
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to start inspection' });
    }
  });

  router.get('/inspect/:inspectId/events', (req, res) => {
    addSseClient(req.params.inspectId, res);
  });

  // --- Android ADB Endpoints ---
  router.get('/adb/status', async (_req, res) => {
    try {
      const adb = await detectAdb(effectiveAdbDeps);
      let devices = [];
      if (adb.available) {
        devices = await listDevices(effectiveAdbDeps).catch(() => []);
      }
      res.json({ adb, devices });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/adb/ls', async (req, res) => {
    try {
      const serial = String(req.query.serial || '').trim();
      const remotePath = String(req.query.path || '/sdcard').trim();
      if (!serial) return res.status(400).json({ error: 'Missing device serial' });
      const entries = await listDirectory(serial, remotePath, effectiveAdbDeps);
      res.json({ path: remotePath, entries });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to read phone folder' });
    }
  });

  router.post('/adb/pull', async (req, res) => {
    try {
      const serial = String(req.body?.serial || '').trim();
      const remotePaths = Array.isArray(req.body?.remotePaths) ? req.body.remotePaths : [];
      if (!serial || remotePaths.length === 0) {
        return res.status(400).json({ error: 'Device serial and remotePaths are required' });
      }
      const { files: pulledEntries, errors } = await pullRemotePaths(
        serial,
        remotePaths,
        stagingRoot,
        effectiveAdbDeps
      );
      const { files, skipped } = await inspectDiscoveredEntries(pulledEntries, {
        originOverride: 'adb',
        adbSerial: serial,
      });
      res.json({ files, skipped, errors, stagingRoot, outputRoot });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to pull files from phone' });
    }
  });

  // Stream original or compressed file directly from disk
  router.get('/media/:fileId', async (req, res) => {
    const item = stagedFiles.get(req.params.fileId);
    if (!item) return res.status(404).end();
    const targetPath =
      req.query.variant === 'compressed' && item.outputPath ? item.outputPath : item.sourcePath;
    try {
      await fs.access(targetPath);
      res.sendFile(targetPath);
    } catch {
      res.status(404).end();
    }
  });

  // Generic real measurement endpoint (exact in-memory for images, 3x1s slice sampling for videos)
  router.post('/estimate', async (req, res) => {
    try {
      const requested = Array.isArray(req.body?.files) ? req.body.files : [];
      if (requested.length === 0) {
        return res.status(400).json({ error: 'No files provided' });
      }

      const valid = requested
        .map((rf) => {
          const staged = stagedFiles.get(rf.fileId);
          if (!staged) return null;
          const raw = Number(rf.settingValue);
          const fallback =
            staged.mediaType === 'image' ? IMAGE_DEFAULTS.defaultQuality : VIDEO_DEFAULTS.defaultCrf;
          return { staged, settingValue: Number.isFinite(raw) ? raw : fallback };
        })
        .filter(Boolean);

      const imageWork = valid.filter((x) => x.staged.mediaType === 'image');
      const videoWork = valid.filter((x) => x.staged.mediaType === 'video');
      const results = [];

      // Measure images in parallel (exact MozJPEG / alpha-PNG buffer size)
      if (imageWork.length > 0) {
        const imgConcurrency = currentImageConcurrency();
        const imgResults = await runWithConcurrency(imageWork, imgConcurrency, async ({ staged, settingValue }) => {
          const prev = staged.metadata?.previousSetting;
          if (prev !== null && prev !== undefined && settingValue >= prev) {
            return {
              fileId: staged.fileId,
              expectedBytes: staged.originalBytes,
              anchorSetting: settingValue,
              measured: true,
            };
          }
          try {
            const exactBytes = await measureExactImageSize(
              staged.sourcePath,
              staged.originalBytes,
              settingValue,
              staged.metadata
            );
            return {
              fileId: staged.fileId,
              expectedBytes: exactBytes,
              anchorSetting: settingValue,
              measured: true,
            };
          } catch {
            return {
              fileId: staged.fileId,
              expectedBytes: estimateImageSize(staged.originalBytes, staged.metadata, settingValue),
              anchorSetting: settingValue,
              measured: false,
            };
          }
        });
        results.push(...imgResults);
      }

      // Measure videos sequentially (3x1s sample slices)
      for (const { staged, settingValue } of videoWork) {
        const prev = staged.metadata?.previousSetting;
        if (prev !== null && prev !== undefined && settingValue <= prev) {
          results.push({
            fileId: staged.fileId,
            expectedBytes: staged.originalBytes,
            anchorSetting: settingValue,
            measured: true,
          });
          continue;
        }
        try {
          const sampled = await measureSampledVideoSize(
            staged.sourcePath,
            staged.originalBytes,
            settingValue,
            staged.metadata,
            { ffmpegBin }
          );
          results.push({
            fileId: staged.fileId,
            expectedBytes: sampled.estimatedBytes,
            anchorSetting: sampled.anchorCrf,
            measured: sampled.sampled,
          });
        } catch {
          results.push({
            fileId: staged.fileId,
            expectedBytes: estimateVideoSize(staged.originalBytes, staged.metadata, settingValue),
            anchorSetting: settingValue,
            measured: false,
          });
        }
      }

      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Measurement failed' });
    }
  });

  router.delete('/staged/:fileId', (req, res) => {
    stagedFiles.delete(req.params.fileId);
    res.json({ ok: true });
  });

  // Start or re-run compression (always reads from original/staged sourcePath)
  router.post('/compress', async (req, res) => {
    try {
      const requestedFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      if (requestedFiles.length === 0) {
        return res.status(400).json({ error: 'No files provided for compression' });
      }

      await fs.mkdir(outputRoot, { recursive: true });

      const jobId = crypto.randomUUID();
      const jobFiles = [];
      let totalOriginalBytes = 0;

      for (const reqFile of requestedFiles) {
        const staged = stagedFiles.get(reqFile.fileId);
        if (!staged) continue;

        const rawSetting = Number(reqFile.settingValue);
        const fallback =
          staged.mediaType === 'image' ? IMAGE_DEFAULTS.defaultQuality : VIDEO_DEFAULTS.defaultCrf;
        const settingValue = Number.isFinite(rawSetting) ? rawSetting : fallback;
        const expectedBytes =
          staged.mediaType === 'image'
            ? estimateImageSize(staged.originalBytes, staged.metadata, settingValue)
            : estimateVideoSize(staged.originalBytes, staged.metadata, settingValue);

        totalOriginalBytes += staged.originalBytes;
        jobFiles.push({
          fileId: staged.fileId,
          originalName: staged.originalName,
          sourcePath: staged.sourcePath,
          relativePath: staged.relativePath,
          mediaType: staged.mediaType,
          origin: staged.origin,
          originalBytes: staged.originalBytes,
          expectedBytes,
          settingValue,
          status: 'pending',
        });
      }

      if (jobFiles.length === 0) {
        return res.status(400).json({ error: 'No valid files found' });
      }

      const imageConcurrency = currentImageConcurrency();
      const jobPayload = {
        jobId,
        status: 'processing',
        outputRoot,
        totalOriginalBytes,
        totalCompressedBytes: 0,
        totalSavedPercent: 0,
        totalDurationMs: 0,
        files: jobFiles,
      };

      await historyStore.addJob(jobPayload);
      res.json({ jobId, totalFiles: jobFiles.length, outputRoot, imageConcurrency });

      processJob(jobId, jobFiles, imageConcurrency).catch((err) => {
        console.error(`Job ${jobId} failed:`, err);
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to start compression' });
    }
  });

  function resolveOutputPath(staged) {
    const relParsed = path.parse(staged.relativePath || staged.originalName);
    let ext = relParsed.ext;
    if (staged.mediaType === 'image') {
      const keepPng = ext.toLowerCase() === '.png' && staged.metadata?.hasAlpha;
      if (!keepPng && (ext.toLowerCase() === '.png' || ext.toLowerCase() === '.webp')) {
        ext = '.jpg';
      }
    } else if (ext.toLowerCase() === '.avi') {
      ext = '.mp4';
    }
    return path.join(outputRoot, relParsed.dir, `${relParsed.name}${ext}`);
  }

  // Cancel an active compression job cleanly
  router.post('/compress/:jobId/cancel', (req, res) => {
    const controller = activeControllers.get(req.params.jobId);
    if (!controller) return res.json({ ok: false, reason: 'Job not running' });
    controller.abort();
    res.json({ ok: true });
  });

  async function processJob(jobId, jobFiles, imageConcurrency = currentImageConcurrency()) {
    const controller = new AbortController();
    activeControllers.set(jobId, controller);
    const jobStart = Date.now();
    let totalOriginalBytes = 0;
    let totalCompressedBytes = 0;
    let cancelled = false;

    const imageItems = jobFiles.filter((f) => stagedFiles.get(f.fileId)?.mediaType === 'image');
    const videoItems = jobFiles.filter((f) => stagedFiles.get(f.fileId)?.mediaType === 'video');
    const imageTimestampPairs = [];

    function finalizeCompletedFile({
      fileItem,
      staged,
      mediaType,
      compressedBytes,
      durationMs,
      outputPath,
      keptOriginal,
      stoppedEarly = false,
      note = '',
    }) {
      const savedBytes = staged.originalBytes - compressedBytes;
      const savedPercent =
        keptOriginal || staged.originalBytes <= 0
          ? 0
          : Number(((savedBytes / staged.originalBytes) * 100).toFixed(1));

      totalOriginalBytes += staged.originalBytes;
      totalCompressedBytes += compressedBytes;
      staged.outputPath = outputPath;

      fileItem.compressedBytes = compressedBytes;
      fileItem.savedPercent = savedPercent;
      fileItem.durationMs = durationMs;
      fileItem.outputPath = outputPath;
      fileItem.keptOriginal = keptOriginal;
      if (stoppedEarly) fileItem.stoppedEarly = true;
      if (note) fileItem.note = note;
      fileItem.status = 'completed';

      emitJobEvent(jobId, 'file-complete', {
        fileId: fileItem.fileId,
        mediaType,
        originalBytes: staged.originalBytes,
        compressedBytes,
        savedPercent,
        durationMs,
        outputPath,
        keptOriginal,
        ...(stoppedEarly ? { stoppedEarly: true, note } : {}),
        settingValue: fileItem.settingValue,
      });
    }

    function recordFileError(fileItem, mediaType, fileStart, err) {
      fileItem.status = 'failed';
      fileItem.error = err.message || 'Compression failed';
      fileItem.durationMs = Date.now() - fileStart;
      emitJobEvent(jobId, 'file-error', {
        fileId: fileItem.fileId,
        mediaType,
        error: fileItem.error,
      });
    }

    async function handleSingleImage(fileItem) {
      if (controller.signal.aborted) {
        cancelled = true;
        return;
      }
      const staged = stagedFiles.get(fileItem.fileId);
      if (!staged) return;

      const fileStart = Date.now();
      emitJobEvent(jobId, 'file-start', {
        fileId: fileItem.fileId,
        originalName: fileItem.originalName,
      });

      const outputPath = resolveOutputPath(staged);
      try {
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await compressImage(staged.sourcePath, outputPath, fileItem.settingValue, staged.metadata, {
          skipCreationTime: true,
        });

        if (controller.signal.aborted) {
          await fs.unlink(outputPath).catch(() => {});
          cancelled = true;
          return;
        }

        const outStats = await fs.stat(outputPath);
        const durationMs = Date.now() - fileStart;

        // Never-Grow Guard: keep original when compressed output isn't smaller
        if (outStats.size >= staged.originalBytes) {
          await fs.unlink(outputPath).catch(() => {});
          finalizeCompletedFile({
            fileItem,
            staged,
            mediaType: 'image',
            compressedBytes: staged.originalBytes,
            durationMs,
            outputPath: '',
            keptOriginal: true,
          });
          return;
        }

        imageTimestampPairs.push({ srcPath: staged.sourcePath, destPath: outputPath });
        finalizeCompletedFile({
          fileItem,
          staged,
          mediaType: 'image',
          compressedBytes: outStats.size,
          durationMs,
          outputPath,
          keptOriginal: false,
        });
      } catch (err) {
        await fs.unlink(outputPath).catch(() => {});
        recordFileError(fileItem, 'image', fileStart, err);
      }
    }

    try {
      // 1. Run images in parallel using adaptive CPU/RAM-safe pool + single batched CreationTime call
      if (imageItems.length > 0) {
        await runWithConcurrency(imageItems, imageConcurrency, handleSingleImage);
        if (imageTimestampPairs.length > 0) {
          await preserveTimestampsBatch(imageTimestampPairs);
        }
      }

      // 2. Run videos sequentially (libx265 already saturates 90%+ CPU per encode)
      for (const fileItem of videoItems) {
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }

        const staged = stagedFiles.get(fileItem.fileId);
        if (!staged) continue;

        const fileStart = Date.now();
        emitJobEvent(jobId, 'file-start', {
          fileId: fileItem.fileId,
          originalName: fileItem.originalName,
        });

        const outputPath = resolveOutputPath(staged);
        try {
          await fs.mkdir(path.dirname(outputPath), { recursive: true });
          const vidOutcome = await compressVideo(
            staged.sourcePath,
            outputPath,
            fileItem.settingValue,
            staged.metadata?.duration || 0,
            ({ percent, elapsedMs, currentOutBytes }) => {
              emitJobEvent(jobId, 'file-progress', {
                fileId: fileItem.fileId,
                percent,
                elapsedMs,
                currentOutBytes,
              });
            },
            controller.signal,
            staged.metadata,
            staged.originalBytes,
            { ffmpegBin }
          );

          if (vidOutcome?.stoppedEarly) {
            await fs.unlink(outputPath).catch(() => {});
            finalizeCompletedFile({
              fileItem,
              staged,
              mediaType: 'video',
              compressedBytes: staged.originalBytes,
              durationMs: Date.now() - fileStart,
              outputPath: '',
              keptOriginal: true,
              stoppedEarly: true,
              note: vidOutcome.reason,
            });
            continue;
          }

          if (controller.signal.aborted) {
            await fs.unlink(outputPath).catch(() => {});
            cancelled = true;
            break;
          }

          const outStats = await fs.stat(outputPath);
          const durationMs = Date.now() - fileStart;

          // Never-Grow Guard: keep original when compressed video isn't smaller
          if (outStats.size >= staged.originalBytes) {
            await fs.unlink(outputPath).catch(() => {});
            finalizeCompletedFile({
              fileItem,
              staged,
              mediaType: 'video',
              compressedBytes: staged.originalBytes,
              durationMs,
              outputPath: '',
              keptOriginal: true,
            });
            continue;
          }

          finalizeCompletedFile({
            fileItem,
            staged,
            mediaType: 'video',
            compressedBytes: outStats.size,
            durationMs,
            outputPath,
            keptOriginal: false,
          });
        } catch (err) {
          if (err.code === 'ABORTED' || controller.signal.aborted) {
            await fs.unlink(outputPath).catch(() => {});
            cancelled = true;
            break;
          }
          await fs.unlink(outputPath).catch(() => {});
          recordFileError(fileItem, 'video', fileStart, err);
        }
      }
    } finally {
      activeControllers.delete(jobId);
    }

    const totalDurationMs = Date.now() - jobStart;
    const totalSavedBytes = totalOriginalBytes - totalCompressedBytes;
    const totalSavedPercent =
      totalOriginalBytes > 0
        ? Number(((totalSavedBytes / totalOriginalBytes) * 100).toFixed(1))
        : 0;

    const summary = {
      status: cancelled ? 'cancelled' : 'completed',
      totalOriginalBytes,
      totalCompressedBytes,
      totalSavedPercent,
      totalDurationMs,
      files: jobFiles,
    };

    await historyStore.updateJob(jobId, summary);

    emitJobEvent(jobId, 'job-complete', {
      jobId,
      cancelled,
      outputRoot,
      totalOriginalBytes,
      totalCompressedBytes,
      totalSavedPercent,
      totalDurationMs,
    });
  }

  router.get('/compress/:jobId/events', (req, res) => {
    addSseClient(req.params.jobId, res);
  });

  // Selective Copy Back endpoint (overwrites compressed files & discards replaced old extensions)
  router.post('/copy-back', async (req, res) => {
    try {
      const requestedIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds : null;
      const items = [];
      for (const staged of stagedFiles.values()) {
        if (requestedIds && !requestedIds.includes(staged.fileId)) continue;
        if (!requestedIds && !staged.outputPath) continue;
        items.push(staged);
      }
      if (items.length === 0) {
        return res.status(400).json({ error: 'No compressed files available to copy back' });
      }
      const outcome = await executeCopyBack(items, { ...copyBackDeps, adbDeps: effectiveAdbDeps, outputRoot });

      // Update staged sourcePath if replaced under a new extension and clear deleted outputPath
      for (const r of outcome.results) {
        if (r.status === 'replaced') {
          const st = stagedFiles.get(r.fileId);
          if (st) {
            if (r.origin === 'pc' && r.destPath) st.sourcePath = r.destPath;
            if (r.origin === 'adb' && r.destPath) st.remoteSourcePath = r.destPath;
            st.outputPath = '';
          }
        }
      }

      res.json(outcome);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Copy Back failed' });
    }
  });

  router.get('/history', async (req, res) => {
    try {
      const requestedLimit = Number(req.query?.limit);
      const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(maxHistoryJobs, Math.floor(requestedLimit))
        : 30;
      const jobs = await historyStore.getAll(limit);
      res.json({ jobs });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/analytics', async (req, res) => {
    try {
      const mode = req.query?.mode === 'all' ? 'all' : 'unique';
      const jobs = await historyStore.getAll(maxHistoryJobs);
      res.json({ ...computeAnalytics(jobs, { mode }), maxHistoryJobs });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to compute analytics' });
    }
  });

  return router;
}
