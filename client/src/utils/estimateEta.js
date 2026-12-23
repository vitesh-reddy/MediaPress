/**
 * Calculate encoding work weight for a video file.
 * Uses pixel-seconds (width * height * duration) normalized to 1080p-seconds,
 * with fallbacks to duration or file size when metadata is missing.
 */
export function getVideoWorkUnits(item) {
  const dur = Number(item?.metadata?.duration || 0);
  const w = Number(item?.metadata?.width || 0);
  const h = Number(item?.metadata?.height || 0);
  if (dur > 0 && w > 0 && h > 0) {
    return (w * h * dur) / (1920 * 1080);
  }
  if (dur > 0) return dur;
  return Math.max(1, (Number(item?.originalBytes) || 1) / (1024 * 1024));
}

/**
 * Compute remaining ms for a single actively-compressing video from its live progress.
 */
export function computeActiveVideoEtaMs(item, nowMs) {
  if (!item || item.status !== 'processing' || !item.startedAt) return 0;
  const pct = Number(item.progress || 0);
  const elapsedMs = Math.max(0, nowMs - item.startedAt);
  if (pct < 2 || pct >= 100 || elapsedMs < 1500) return 0;
  return Math.round((elapsedMs * (100 - pct)) / pct);
}

/**
 * Compute accurate batch ETA by separating images (parallel pool) and videos
 * (sequential, measured via pixel-seconds throughput of completed + active videos).
 */
export function computeBatchEta({ files, nowMs, isCompressing, imageConcurrency = 4 }) {
  if (!isCompressing || !Array.isArray(files) || files.length === 0) {
    return { etaMs: 0, etaPending: false, activeVideoEtaMs: 0 };
  }

  // --- Images ---
  const doneImgs = files.filter((f) => f.mediaType === 'image' && f.status === 'completed' && f.durationMs > 0);
  const queuedImgs = files.filter((f) => f.mediaType === 'image' && f.status === 'pending');
  const activeImgs = files.filter((f) => f.mediaType === 'image' && f.status === 'processing');

  let imageEtaMs = 0;
  let imagePending = false;
  if (queuedImgs.length > 0 || activeImgs.length > 0) {
    if (doneImgs.length > 0) {
      const avgImgMs = doneImgs.reduce((sum, f) => sum + f.durationMs, 0) / doneImgs.length;
      const workers = Math.max(1, imageConcurrency);
      imageEtaMs = (avgImgMs * (queuedImgs.length + activeImgs.length * 0.5)) / workers;
    } else {
      imagePending = true;
    }
  }

  // --- Videos ---
  const doneVids = files.filter((f) => f.mediaType === 'video' && f.status === 'completed' && f.durationMs > 0);
  const activeVid = files.find((f) => f.mediaType === 'video' && f.status === 'processing');
  const queuedVids = files.filter((f) => f.mediaType === 'video' && f.status === 'pending');

  let videoEtaMs = 0;
  let videoPending = false;
  const activeVideoEtaMs = computeActiveVideoEtaMs(activeVid, nowMs);

  if (activeVid || queuedVids.length > 0) {
    // Accumulate real measured work units & elapsed ms from completed videos + active progress
    let measuredUnits = 0;
    let measuredMs = 0;

    for (const v of doneVids) {
      measuredUnits += getVideoWorkUnits(v);
      measuredMs += v.durationMs;
    }

    if (activeVid && activeVid.startedAt) {
      const pct = Number(activeVid.progress || 0);
      const elapsed = Math.max(0, nowMs - activeVid.startedAt);
      if (pct >= 2 && elapsed >= 1500) {
        measuredUnits += getVideoWorkUnits(activeVid) * (pct / 100);
        measuredMs += elapsed;
      }
    }

    // Add active video's remaining time
    if (activeVid) {
      if (activeVideoEtaMs > 0) {
        videoEtaMs += activeVideoEtaMs;
      } else if (measuredUnits > 0 && measuredMs > 0) {
        const remFrac = Math.max(0, 1 - Number(activeVid.progress || 0) / 100);
        videoEtaMs += getVideoWorkUnits(activeVid) * remFrac * (measuredMs / measuredUnits);
      } else {
        videoPending = true;
      }
    }

    // Add queued videos using measured ms per 1080p-second
    if (queuedVids.length > 0) {
      if (measuredUnits > 0 && measuredMs > 0) {
        const msPerUnit = measuredMs / measuredUnits;
        const queuedUnits = queuedVids.reduce((sum, v) => sum + getVideoWorkUnits(v), 0);
        videoEtaMs += queuedUnits * msPerUnit;
      } else {
        videoPending = true;
      }
    }
  }

  const totalEtaMs = Math.round(imageEtaMs + videoEtaMs);
  return {
    etaMs: totalEtaMs,
    etaPending: (imagePending || videoPending) && totalEtaMs === 0,
    activeVideoEtaMs,
  };
}
