import path from 'node:path';

/**
 * Derive a stable top-level folder label from a relativePath or sourcePath.
 */
function extractFolderName(file) {
  const rel = String(file?.relativePath || '').trim();
  if (rel) {
    const normalized = rel.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length >= 2) return parts[0];
  }
  const src = String(file?.sourcePath || '').trim();
  if (src) {
    const dir = path.win32.dirname(src);
    const base = path.win32.basename(dir);
    if (base && base !== '.' && base !== '\\') return base;
  }
  return 'Individual files';
}

function getLocalDateKey(isoStr) {
  const d = new Date(isoStr || 0);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calcPct(originalBytes, targetBytes) {
  if (!originalBytes || originalBytes <= 0) return 0;
  return Number((((originalBytes - targetBytes) / originalBytes) * 100).toFixed(1));
}

function emptyBucket() {
  return {
    count: 0,
    originalBytes: 0,
    compressedBytes: 0,
    savedBytes: 0,
    savedPercent: 0,
    keptOriginal: 0,
    stoppedEarly: 0,
    totalDurationMs: 0,
    avgDurationMs: 0,
  };
}

function finalizeBucket(b) {
  b.savedBytes = b.originalBytes - b.compressedBytes;
  b.savedPercent = calcPct(b.originalBytes, b.compressedBytes);
  b.avgDurationMs = b.count > 0 ? Math.round(b.totalDurationMs / b.count) : 0;
  return b;
}

function addFileToBucket(bucket, f) {
  bucket.count += 1;
  bucket.originalBytes += f.originalBytes;
  bucket.compressedBytes += f.compressedBytes;
  if (f.keptOriginal) bucket.keptOriginal += 1;
  if (f.stoppedEarly) bucket.stoppedEarly += 1;
  bucket.totalDurationMs += f.durationMs;
}

function buildSettingBreakdown(records, mediaType) {
  const map = new Map();
  for (const f of records) {
    if (f.mediaType !== mediaType) continue;
    const key = Number.isFinite(Number(f.settingValue)) ? Number(f.settingValue) : -1;
    if (!map.has(key)) map.set(key, { setting: key, ...emptyBucket() });
    addFileToBucket(map.get(key), f);
  }
  return Array.from(map.values())
    .map(finalizeBucket)
    .sort((a, b) => a.setting - b.setting);
}

/**
 * Compute accurate compression analytics strictly from completed file records.
 * - Never counts orphaned `processing`, `pending`, or `failed` files toward byte savings.
 * - Supports `mode: 'unique'` (latest completed record per relativePath + originalBytes)
 *   and `mode: 'all'` (every completed compression attempt across all runs).
 */
export function computeAnalytics(jobs = [], { mode = 'unique' } = {}) {
  const safeJobs = Array.isArray(jobs) ? jobs : [];
  const normalizedMode = mode === 'all' ? 'all' : 'unique';

  // Run-level counts & wall-clock durations (exclude orphaned processing jobs with 0 completed work)
  const runs = {
    total: safeJobs.length,
    completed: 0,
    cancelled: 0,
    interrupted: 0,
    totalWallClockMs: 0,
  };

  let failedFileCount = 0;
  const allCompleted = [];

  for (const job of safeJobs) {
    if (!job || typeof job !== 'object') continue;
    const st = String(job.status || '');
    if (st === 'completed') runs.completed += 1;
    else if (st === 'cancelled') runs.cancelled += 1;
    else runs.interrupted += 1;

    const files = Array.isArray(job.files) ? job.files : [];
    const jobCompleted = [];
    for (const f of files) {
      if (!f || typeof f !== 'object') continue;
      if (f.status === 'failed') {
        failedFileCount += 1;
        continue;
      }
      if (f.status !== 'completed') continue;
      const orig = Number(f.originalBytes);
      const comp = Number(f.compressedBytes);
      if (!Number.isFinite(orig) || orig <= 0 || !Number.isFinite(comp) || comp < 0) continue;

      jobCompleted.push({
        fileId: f.fileId || '',
        originalName: String(f.originalName || 'file'),
        relativePath: String(f.relativePath || f.originalName || 'file'),
        sourcePath: String(f.sourcePath || ''),
        mediaType: f.mediaType === 'video' ? 'video' : 'image',
        origin: f.origin === 'adb' || f.origin === 'mtp-temp' || f.origin === 'pc' ? f.origin : 'unknown',
        originalBytes: orig,
        compressedBytes: comp,
        expectedBytes: Number.isFinite(Number(f.expectedBytes)) && Number(f.expectedBytes) > 0 ? Number(f.expectedBytes) : 0,
        settingValue: Number.isFinite(Number(f.settingValue)) ? Number(f.settingValue) : null,
        durationMs: Number.isFinite(Number(f.durationMs)) && Number(f.durationMs) > 0 ? Number(f.durationMs) : 0,
        keptOriginal: Boolean(f.keptOriginal),
        stoppedEarly: Boolean(f.stoppedEarly),
        dateKey: getLocalDateKey(job.createdAt),
        createdAt: job.createdAt || '',
      });
    }

    if (jobCompleted.length > 0 && Number.isFinite(Number(job.totalDurationMs)) && Number(job.totalDurationMs) > 0) {
      runs.totalWallClockMs += Number(job.totalDurationMs);
    }
    allCompleted.push(...jobCompleted);
  }

  // Sort newest-first so unique deduplication retains each file's latest completed run
  const ordered = [...allCompleted].sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime() || 0;
    const tb = new Date(b.createdAt || 0).getTime() || 0;
    return tb - ta;
  });

  const uniqueMap = new Map();
  for (const rec of ordered) {
    const key = `${rec.relativePath.toLowerCase()}|${rec.originalBytes}`;
    if (!uniqueMap.has(key)) uniqueMap.set(key, rec);
  }

  const activeRecords = normalizedMode === 'all' ? ordered : Array.from(uniqueMap.values());
  const duplicateCount = Math.max(0, ordered.length - uniqueMap.size);

  // Totals & media breakdown
  const totals = emptyBucket();
  const byType = { image: emptyBucket(), video: emptyBucket() };
  const originMap = new Map();
  const folderMap = new Map();
  const dailyMap = new Map();

  // Estimate accuracy tracking
  let estCount = 0;
  let estAbsErrSum = 0;
  let estSignedBiasSum = 0;
  let estWithin10 = 0;

  for (const f of activeRecords) {
    addFileToBucket(totals, f);
    addFileToBucket(byType[f.mediaType], f);

    if (!originMap.has(f.origin)) originMap.set(f.origin, { origin: f.origin, ...emptyBucket() });
    addFileToBucket(originMap.get(f.origin), f);

    const folder = extractFolderName(f);
    if (!folderMap.has(folder)) folderMap.set(folder, { folder, ...emptyBucket() });
    addFileToBucket(folderMap.get(folder), f);

    if (f.dateKey !== 'unknown') {
      if (!dailyMap.has(f.dateKey)) dailyMap.set(f.dateKey, { date: f.dateKey, ...emptyBucket() });
      addFileToBucket(dailyMap.get(f.dateKey), f);
    }

    if (f.expectedBytes > 0 && f.originalBytes > 0) {
      const errPct = ((f.expectedBytes - f.compressedBytes) / f.originalBytes) * 100;
      const absErr = Math.abs(errPct);
      estCount += 1;
      estAbsErrSum += absErr;
      estSignedBiasSum += errPct;
      if (absErr <= 10) estWithin10 += 1;
    }
  }

  finalizeBucket(totals);
  finalizeBucket(byType.image);
  finalizeBucket(byType.video);

  const byOrigin = Array.from(originMap.values())
    .map(finalizeBucket)
    .sort((a, b) => b.savedBytes - a.savedBytes);

  const allFolders = Array.from(folderMap.values())
    .map(finalizeBucket)
    .sort((a, b) => b.savedBytes - a.savedBytes);
  const topFolders = allFolders.slice(0, 10);
  const otherFolderCount = Math.max(0, allFolders.length - topFolders.length);

  const daily = Array.from(dailyMap.values())
    .map(finalizeBucket)
    .sort((a, b) => a.date.localeCompare(b.date));

  const topSavers = [...activeRecords]
    .filter((f) => f.originalBytes > f.compressedBytes)
    .sort((a, b) => (b.originalBytes - b.compressedBytes) - (a.originalBytes - a.compressedBytes))
    .slice(0, 6)
    .map((f) => ({
      originalName: f.originalName,
      folder: extractFolderName(f),
      mediaType: f.mediaType,
      settingValue: f.settingValue,
      originalBytes: f.originalBytes,
      compressedBytes: f.compressedBytes,
      savedBytes: f.originalBytes - f.compressedBytes,
      savedPercent: calcPct(f.originalBytes, f.compressedBytes),
    }));

  const estimateAccuracy = {
    sampleCount: estCount,
    meanAbsErrorPct: estCount > 0 ? Number((estAbsErrSum / estCount).toFixed(1)) : 0,
    avgBiasPct: estCount > 0 ? Number((estSignedBiasSum / estCount).toFixed(1)) : 0,
    within10PctShare: estCount > 0 ? Number(((estWithin10 / estCount) * 100).toFixed(1)) : 0,
  };

  return {
    mode: normalizedMode,
    runs,
    failedFileCount,
    allCompletedCount: ordered.length,
    uniqueFileCount: uniqueMap.size,
    duplicateCount,
    totals,
    byType,
    bySetting: {
      image: buildSettingBreakdown(activeRecords, 'image'),
      video: buildSettingBreakdown(activeRecords, 'video'),
    },
    byOrigin,
    topFolders,
    otherFolderCount,
    daily,
    topSavers,
    estimateAccuracy,
  };
}
