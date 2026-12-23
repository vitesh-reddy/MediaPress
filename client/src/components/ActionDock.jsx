import {
  ArrowLeftRight,
  Check,
  Clock,
  Loader2,
  Play,
  RotateCw,
  Square,
  Trash2,
} from 'lucide-react';
import { formatBytes, calcSavedPercent } from '../utils/estimateSize.js';
import { formatClock, formatElapsed } from '../utils/fileState.js';

export function ActionDock({
  totalCount,
  totalOriginal,
  totalTarget,
  hasEstimates,
  actionState,
  copyBackCount,
  isCompressing,
  isCopyingBack,
  isInspecting,
  showTimer,
  liveBatchMs,
  batchProgress,
  etaMs,
  etaPending,
  onClearAll,
  onStop,
  onCopyBack,
  onPrimaryAction,
}) {
  if (totalCount === 0) return null;
  const savedBytes = totalOriginal - totalTarget;
  const savedPct = calcSavedPercent(totalOriginal, totalTarget);

  return (
    <footer className="dock" aria-label="Batch actions">
      {isCompressing && (
        <div className="dock__progress" aria-label={`Batch progress ${batchProgress.percent}%`}>
          <div className="dock__progress-fill" style={{ width: `${batchProgress.percent}%` }} />
        </div>
      )}

      <div className="dock__stats mono">
        <span>
          {isCompressing
            ? `${batchProgress.done}/${batchProgress.total}`
            : `${totalCount} file${totalCount === 1 ? '' : 's'}`}
        </span>
        <span>·</span>
        <span>{formatBytes(totalOriginal)}</span>
        <span>→</span>
        <strong>
          {hasEstimates ? '~' : ''}
          {formatBytes(totalTarget)}
        </strong>
        <span className="saved-summary" style={{ color: savedBytes < 0 ? 'var(--color-warning)' : undefined }}>
          · {hasEstimates ? 'Est. ' : ''}
          {savedBytes >= 0 ? `Saved ${formatBytes(savedBytes)}` : `+${formatBytes(Math.abs(savedBytes))}`}
        </span>
        <span className={`delta-pill ${savedBytes < 0 ? 'delta-pill--warn' : ''}`}>
          {savedBytes >= 0 ? `-${savedPct}%` : `+${Math.abs(savedPct)}%`}
        </span>
        {showTimer && (
          <span className="timer-chip">
            <Clock size={13} aria-hidden="true" />
            <span>{isCompressing ? formatClock(liveBatchMs) : formatElapsed(liveBatchMs)}</span>
          </span>
        )}
        {isCompressing && (etaMs > 1000 || etaPending) && (
          <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
            {etaMs > 1000 ? `ETA ~${formatClock(etaMs)}` : 'Estimating ETA…'}
          </span>
        )}
      </div>

      <div className="dock__actions">
        {isCompressing ? (
          <button type="button" className="btn btn--danger-soft" onClick={onStop}>
            <Square size={13} aria-hidden="true" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn--ghost"
            disabled={isCopyingBack}
            onClick={onClearAll}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Clear</span>
          </button>
        )}

        {copyBackCount > 0 && !isCompressing && (
          <button
            type="button"
            className="btn btn--copyback"
            disabled={isCopyingBack || isInspecting}
            onClick={onCopyBack}
          >
            {isCopyingBack ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <ArrowLeftRight size={14} aria-hidden="true" />
            )}
            <span>Copy Back ({copyBackCount})</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn--primary"
          disabled={isCompressing || isCopyingBack || isInspecting || actionState.disabled}
          onClick={onPrimaryAction}
        >
          {isCompressing ? (
            <>
              <Loader2 size={15} className="spin" aria-hidden="true" />
              <span>Compressing…</span>
            </>
          ) : actionState.mode === 'recompress-changed' ? (
            <>
              <RotateCw size={15} aria-hidden="true" />
              <span>{actionState.label}</span>
            </>
          ) : actionState.mode === 'up-to-date' ? (
            <>
              <Check size={15} aria-hidden="true" />
              <span>{actionState.label}</span>
            </>
          ) : (
            <>
              <Play size={15} aria-hidden="true" />
              <span>{actionState.label}</span>
            </>
          )}
        </button>
      </div>
    </footer>
  );
}
