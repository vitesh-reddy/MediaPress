import { memo } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Minus,
  Plus,
  RotateCw,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  IMAGE_BOUNDS,
  VIDEO_BOUNDS,
  formatBytes,
  formatDuration,
  calcSavedPercent,
} from '../utils/estimateSize.js';
import { formatClock, formatElapsed } from '../utils/fileState.js';
import { computeActiveVideoEtaMs } from '../utils/estimateEta.js';

const STATUS_LABELS = {
  idle: 'Ready',
  pending: 'Queued',
  processing: 'Compressing',
  completed: 'Compressed',
  modified: 'Modified',
  failed: 'Failed',
};

function MediaRowInner({
  item,
  index,
  totalInSection,
  nowMs,
  onToggleDefault,
  onChangeSetting,
  onMove,
  onRemove,
  onOpenExternal,
  onRevealOutput,
  onRecompressSingle,
  isCompressing,
}) {
  const isVideo = item.mediaType === 'video';
  const bounds = isVideo ? VIDEO_BOUNDS : IMAGE_BOUNDS;
  const labelPrefix = isVideo ? 'CRF' : 'Q';

  const isLocked = item.useDefault !== false;
  const canAdjust = !isCompressing && !isLocked;
  const canDec = canAdjust && item.settingValue > bounds.min;
  const canInc = canAdjust && item.settingValue < bounds.max;

  const statusKey = item.status || 'idle';
  const expectedSavedBytes = Math.max(0, item.originalBytes - item.expectedBytes);
  const expectedSavedPct = calcSavedPercent(item.originalBytes, item.expectedBytes);
  const actualSavedBytes = item.compressedBytes
    ? item.originalBytes - item.compressedBytes
    : 0;
  const liveElapsedMs =
    statusKey === 'processing' && item.startedAt ? Math.max(0, nowMs - item.startedAt) : item.durationMs || 0;
  const activeEtaMs = isVideo ? computeActiveVideoEtaMs(item, nowMs) : 0;

  return (
    <div className={`media-row media-row--${statusKey}`} role="listitem">
      <div className="media-row__order">
        <button
          type="button"
          className="order-btn"
          disabled={isCompressing || index === 0}
          onClick={() => onMove(item.fileId, -1)}
          aria-label={`Move ${item.originalName} up`}
          title="Move up"
        >
          <ArrowUp size={12} aria-hidden="true" />
        </button>
        <span className="order-num mono">{index + 1}</span>
        <button
          type="button"
          className="order-btn"
          disabled={isCompressing || index === totalInSection - 1}
          onClick={() => onMove(item.fileId, 1)}
          aria-label={`Move ${item.originalName} down`}
          title="Move down"
        >
          <ArrowDown size={12} aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        className="thumb-btn"
        onClick={() => onOpenExternal(item.sourcePath)}
        aria-label={`Open ${item.originalName}`}
        title="Open original"
      >
        {item.thumbUrl ? (
          <img
            src={item.thumbUrl}
            alt={item.originalName}
            width="48"
            height="48"
            decoding="async"
            loading="lazy"
          />
        ) : isVideo ? (
          <Film size={18} aria-hidden="true" />
        ) : (
          <ImageIcon size={18} aria-hidden="true" />
        )}
        <span className="thumb-btn__overlay" aria-hidden="true">
          <ExternalLink size={14} />
        </span>
      </button>

      <div className="media-row__info">
        <div className="media-row__title-line">
          <span className="media-row__name" title={item.remoteSourcePath || item.sourcePath}>
            {item.relativePath || item.originalName}
          </span>
          {item.origin === 'adb' && (
            <span className="origin-tag origin-tag--adb" title={item.remoteSourcePath}>
              ADB
            </span>
          )}
          {item.origin === 'mtp-temp' && (
            <span className="origin-tag origin-tag--mtp-temp" title="Copied from phone via Windows MTP">
              MTP
            </span>
          )}
          <span className={`status-chip status-chip--${statusKey}`}>
            {item.keptOriginal && statusKey === 'completed'
              ? 'Kept Original'
              : item.copiedBack && statusKey === 'completed'
                ? 'Copied Back'
                : STATUS_LABELS[statusKey] || 'Ready'}
          </span>
        </div>

        <div className="media-row__meta mono">
          {item.metadata?.width > 0 ? `${item.metadata.width}×${item.metadata.height}` : ''}
          {isVideo && item.metadata?.duration > 0 ? ` · ${formatDuration(item.metadata.duration * 1000)}` : ''}
          {item.metadata?.alreadyCompressed && statusKey !== 'completed' && (
            <span className="prev-note">
              {' · '}
              {item.metadata?.previousSetting !== null && item.metadata?.previousSetting !== undefined
                ? `Was ${labelPrefix} ${item.metadata.previousSetting}`
                : 'Compressed before'}
            </span>
          )}
          {statusKey === 'modified' && item.lastCompressedSetting !== undefined && !item.metadata?.alreadyCompressed
            ? ` · Was ${labelPrefix} ${item.lastCompressedSetting}`
            : ''}
        </div>

        {statusKey === 'processing' && (
          <div className="row-progress" aria-label={`Progress ${item.progress || 0}%`}>
            <div className="row-progress__fill" style={{ width: `${item.progress || 2}%` }} />
          </div>
        )}
        {statusKey === 'failed' && (
          <div className="row-error" title={item.error}>
            {item.error || 'Compression failed'}
          </div>
        )}
      </div>

      <label
        className={`default-lock ${isLocked ? 'default-lock--on' : ''}`}
        title={isLocked ? 'Follows section default' : 'Custom value'}
      >
        <input
          type="checkbox"
          checked={isLocked}
          disabled={isCompressing}
          onChange={(e) => onToggleDefault(item.fileId, e.target.checked)}
          aria-label={`Use default for ${item.originalName}`}
        />
        {isLocked ? <Lock size={12} aria-hidden="true" /> : <Unlock size={12} aria-hidden="true" />}
        <span>Default</span>
      </label>

      <div className={`stepper ${isLocked ? 'stepper--locked' : ''}`}>
        <button
          type="button"
          className="stepper__btn"
          disabled={!canDec}
          onClick={() => onChangeSetting(item.fileId, Math.max(bounds.min, item.settingValue - bounds.step))}
          aria-label={`Decrease ${labelPrefix} for ${item.originalName}`}
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <div className="stepper__val mono">
          <span className="stepper__prefix">{labelPrefix}</span>
          <strong>{item.settingValue}</strong>
        </div>
        <button
          type="button"
          className="stepper__btn"
          disabled={!canInc}
          onClick={() => onChangeSetting(item.fileId, Math.min(bounds.max, item.settingValue + bounds.step))}
          aria-label={`Increase ${labelPrefix} for ${item.originalName}`}
        >
          <Plus size={13} aria-hidden="true" />
        </button>
      </div>

      <div className="size-compare mono">
        {statusKey === 'completed' ? (
          <>
            <div className="size-compare__flow">
              <span>{formatBytes(item.originalBytes)}</span>
              <span className="size-compare__arrow">→</span>
              <span className="size-compare__target size-compare__target--done">
                {formatBytes(item.compressedBytes)}
              </span>
            </div>
            <div className="size-compare__sub size-compare__sub--saved">
              {item.keptOriginal ? (
                <span style={{ color: 'var(--color-text-secondary)' }}>
                  {item.stoppedEarly ? 'Stopped early' : 'Already smallest'}
                </span>
              ) : (
                <>
                  <span style={{ color: actualSavedBytes < 0 ? 'var(--color-warning)' : undefined }}>
                    {actualSavedBytes >= 0 ? `Saved ${formatBytes(actualSavedBytes)}` : `+${formatBytes(Math.abs(actualSavedBytes))}`}
                  </span>
                  <span className={`delta-pill ${actualSavedBytes < 0 ? 'delta-pill--warn' : ''}`}>
                    {item.savedPercent >= 0 ? `-${item.savedPercent}%` : `+${Math.abs(item.savedPercent)}%`}
                  </span>
                </>
              )}
              <span style={{ color: 'var(--color-text-muted)' }}>{formatElapsed(item.durationMs)}</span>
            </div>
          </>
        ) : statusKey === 'processing' ? (
          <>
            <div className="size-compare__flow">
              <span>{formatBytes(item.originalBytes)}</span>
              <span className="size-compare__arrow">→</span>
              <span className="size-compare__target size-compare__target--busy">
                {item.progress || 0}%
              </span>
            </div>
            <div className="size-compare__sub size-compare__sub--live">
              <span>{formatClock(liveElapsedMs)}</span>
              {activeEtaMs > 1000 && (
                <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>
                  · ~{formatClock(activeEtaMs)} left
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="size-compare__flow">
              <span>{formatBytes(item.originalBytes)}</span>
              <span className="size-compare__arrow">→</span>
              <span className="size-compare__target">
                {item.measureAnchor ? '' : '~'}
                {formatBytes(item.expectedBytes)}
              </span>
            </div>
            <div className="size-compare__sub">
              {item.measureAnchor && (
                <span className="measured-dot" title="Measured from real file" aria-label="Measured" />
              )}
              {statusKey === 'pending'
                ? 'Queued…'
                : item.expectedBytes >= item.originalBytes * 0.99
                  ? 'No savings expected'
                  : item.expectedBytes >= item.originalBytes * 0.96
                    ? 'May not shrink'
                    : `${item.measureAnchor ? 'Save' : 'Est. save'} ${formatBytes(expectedSavedBytes)} (-${expectedSavedPct}%)`}
            </div>
          </>
        )}
      </div>

      <div className="row-actions">
        {(statusKey === 'modified' || statusKey === 'failed') && (
          <button
            type="button"
            className="icon-btn icon-btn--info"
            disabled={isCompressing}
            onClick={() => onRecompressSingle(item.fileId)}
            aria-label={`Re-compress ${item.originalName}`}
            title="Re-compress this file"
          >
            <RotateCw size={14} aria-hidden="true" />
          </button>
        )}
        {item.outputPath && (statusKey === 'completed' || statusKey === 'modified') && (
          <>
            <button
              type="button"
              className="icon-btn icon-btn--accent"
              onClick={() => onOpenExternal(item.outputPath)}
              aria-label={`Open compressed ${item.originalName}`}
              title="Open compressed file"
            >
              <ExternalLink size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onRevealOutput(item.outputPath)}
              aria-label={`Show ${item.originalName} in folder`}
              title="Show in folder"
            >
              <FolderOpen size={14} aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          className="icon-btn icon-btn--danger"
          disabled={isCompressing}
          onClick={() => onRemove(item.fileId)}
          aria-label={`Remove ${item.originalName}`}
          title="Remove"
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export const MediaRow = memo(MediaRowInner);
