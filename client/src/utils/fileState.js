import { estimateImageSize, estimateVideoSize } from './estimateSize.js';

export function computeExpectedBytes(item, settingValue) {
  const anchor = item.measureAnchor || null;
  return item.mediaType === 'image'
    ? estimateImageSize(item.originalBytes, item.metadata, settingValue, anchor)
    : estimateVideoSize(item.originalBytes, item.metadata, settingValue, anchor);
}

export function formatClock(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${m}:${s}` : `${m}:${s}`;
}

export function formatElapsed(ms) {
  const safe = Math.max(0, Number(ms) || 0);
  if (safe < 10_000) {
    return `${(safe / 1000).toFixed(1)}s`;
  }
  return formatClock(safe);
}

export function moveItemInGroup(files, fileId, direction) {
  const target = files.find((f) => f.fileId === fileId);
  if (!target) return files;

  const groupIndices = [];
  files.forEach((f, idx) => {
    if (f.mediaType === target.mediaType) groupIndices.push(idx);
  });

  const posInGroup = groupIndices.findIndex((idx) => files[idx].fileId === fileId);
  const swapPos = posInGroup + direction;
  if (posInGroup === -1 || swapPos < 0 || swapPos >= groupIndices.length) {
    return files;
  }

  const next = [...files];
  const a = groupIndices[posInGroup];
  const b = groupIndices[swapPos];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export function sortGroupItems(files, mediaType, sortBy) {
  if (!sortBy || sortBy === 'manual') return files;

  const group = files.filter((f) => f.mediaType === mediaType);
  const others = files.filter((f) => f.mediaType !== mediaType);

  const sorted = [...group].sort((a, b) => {
    switch (sortBy) {
      case 'name-asc':
        return a.originalName.localeCompare(b.originalName);
      case 'name-desc':
        return b.originalName.localeCompare(a.originalName);
      case 'size-desc':
        return b.originalBytes - a.originalBytes;
      case 'size-asc':
        return a.originalBytes - b.originalBytes;
      case 'date-desc':
        return (b.modifiedAt || 0) - (a.modifiedAt || 0) || a.originalName.localeCompare(b.originalName);
      case 'date-asc':
        return (a.modifiedAt || 0) - (b.modifiedAt || 0) || a.originalName.localeCompare(b.originalName);
      default:
        return 0;
    }
  });

  return mediaType === 'image' ? [...sorted, ...others] : [...others, ...sorted];
}

function resolveStatusAfterSettingChange(item, nextVal) {
  if (item.status !== 'completed' && item.status !== 'modified') return item.status;
  if (item.lastCompressedSetting === undefined || item.lastCompressedSetting === null) {
    return item.settingValue !== nextVal ? 'modified' : item.status;
  }
  return nextVal === item.lastCompressedSetting ? 'completed' : 'modified';
}

export function applySectionDefault(files, mediaType, nextDefault) {
  return files.map((item) => {
    if (item.mediaType !== mediaType || item.useDefault === false) return item;
    return {
      ...item,
      settingValue: nextDefault,
      expectedBytes: computeExpectedBytes(item, nextDefault),
      status: resolveStatusAfterSettingChange(item, nextDefault),
    };
  });
}

export function toggleFileDefault(files, fileId, useDefault, sectionDefault) {
  return files.map((item) => {
    if (item.fileId !== fileId) return item;
    const nextVal = useDefault ? sectionDefault : item.settingValue;
    return {
      ...item,
      useDefault,
      settingValue: nextVal,
      expectedBytes: computeExpectedBytes(item, nextVal),
      status: resolveStatusAfterSettingChange(item, nextVal),
    };
  });
}

export function updateFileSetting(files, fileId, nextValue) {
  return files.map((item) => {
    if (item.fileId !== fileId) return item;
    return {
      ...item,
      settingValue: nextValue,
      expectedBytes: computeExpectedBytes(item, nextValue),
      status: resolveStatusAfterSettingChange(item, nextValue),
    };
  });
}

export function resetSectionDefaults(files, mediaType, sectionDefault) {
  return files.map((item) => {
    if (item.mediaType !== mediaType || item.useDefault !== false) return item;
    return {
      ...item,
      useDefault: true,
      settingValue: sectionDefault,
      expectedBytes: computeExpectedBytes(item, sectionDefault),
      status: resolveStatusAfterSettingChange(item, sectionDefault),
    };
  });
}

export function getCompressionActionState(files) {
  if (files.length === 0) {
    return { mode: 'empty', label: 'Compress', targets: [], disabled: true };
  }

  const idleOrFailed = files.filter((f) => f.status === 'idle' || f.status === 'failed' || !f.status);
  const modified = files.filter((f) => f.status === 'modified');
  const actionable = files.filter(
    (f) => f.status !== 'completed' && f.status !== 'pending' && f.status !== 'processing'
  );

  if (actionable.length === 0) {
    return { mode: 'up-to-date', label: 'All Compressed', targets: [], disabled: true };
  }

  if (modified.length > 0 && idleOrFailed.length === 0) {
    return {
      mode: 'recompress-changed',
      label: `Re-compress Changed (${modified.length})`,
      targets: modified,
      disabled: false,
    };
  }

  if (modified.length > 0 && idleOrFailed.length > 0) {
    return {
      mode: 'compress-changed',
      label: `Compress Pending (${actionable.length})`,
      targets: actionable,
      disabled: false,
    };
  }

  return {
    mode: 'compress-all',
    label: `Compress (${idleOrFailed.length})`,
    targets: idleOrFailed,
    disabled: false,
  };
}

export function getCopyBackTargets(files) {
  return files.filter((f) => Boolean(f.outputPath) && (f.status === 'completed' || f.status === 'modified'));
}
