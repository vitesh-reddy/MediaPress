import { Film, Gauge, Image as ImageIcon, Loader2, Minus, Plus } from 'lucide-react';
import { VirtualMediaList } from './VirtualMediaList.jsx';
import { MediaRow } from './MediaRow.jsx';
import {
  IMAGE_BOUNDS,
  VIDEO_BOUNDS,
  formatBytes,
  calcSavedPercent,
} from '../utils/estimateSize.js';

export function MediaSection({
  title,
  mediaType,
  items,
  defaultSetting,
  sortBy,
  onSortChange,
  onChangeSectionDefault,
  onResetSectionDefaults,
  onToggleDefault,
  onChangeSetting,
  onMove,
  onRemove,
  onOpenExternal,
  onRevealOutput,
  onRecompressSingle,
  onMeasureSection,
  isMeasuring,
  isCompressing,
  nowMs,
}) {
  const isVideo = mediaType === 'video';
  const bounds = isVideo ? VIDEO_BOUNDS : IMAGE_BOUNDS;
  const labelPrefix = isVideo ? 'CRF' : 'Q';

  const totalOriginal = items.reduce((acc, f) => acc + f.originalBytes, 0);
  const totalTarget = items.reduce(
    (acc, f) => acc + (f.status === 'completed' ? f.compressedBytes : f.expectedBytes),
    0
  );
  const hasEstimates = items.some((f) => f.status !== 'completed');
  const totalSavedBytes = totalOriginal - totalTarget;
  const savedPct = calcSavedPercent(totalOriginal, totalTarget);
  const customCount = items.filter((f) => f.useDefault === false).length;

  return (
    <section className="panel" aria-label={title}>
      <div className="panel__header">
        <div className="panel__title">
          {isVideo ? <Film size={16} aria-hidden="true" /> : <ImageIcon size={16} aria-hidden="true" />}
          <h2>{title}</h2>
          <span className="panel__badge">{items.length}</span>
        </div>

        <div className="panel__controls">
          <span className="control-label">Default</span>
          <div className="stepper" title={isVideo ? 'CRF 18–30 (step 2)' : 'Quality 50–95 (step 5)'}>
            <button
              type="button"
              className="stepper__btn"
              disabled={isCompressing || defaultSetting <= bounds.min}
              onClick={() => onChangeSectionDefault(Math.max(bounds.min, defaultSetting - bounds.step))}
              aria-label={`Decrease default ${title} setting`}
            >
              <Minus size={13} aria-hidden="true" />
            </button>
            <div className="stepper__val mono">
              <span className="stepper__prefix">{labelPrefix}</span>
              <strong>{defaultSetting}</strong>
            </div>
            <button
              type="button"
              className="stepper__btn"
              disabled={isCompressing || defaultSetting >= bounds.max}
              onClick={() => onChangeSectionDefault(Math.min(bounds.max, defaultSetting + bounds.step))}
              aria-label={`Increase default ${title} setting`}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>

          {customCount > 0 && (
            <button
              type="button"
              className="reset-link"
              disabled={isCompressing}
              onClick={onResetSectionDefaults}
              title="Reset custom overrides back to section default"
            >
              Reset ({customCount})
            </button>
          )}

          {items.length > 0 && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={isCompressing || isMeasuring}
              onClick={onMeasureSection}
              title={isVideo ? 'Sample real video clips for accurate size estimate' : 'Measure exact image sizes in memory'}
            >
              {isMeasuring ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Gauge size={13} aria-hidden="true" />
              )}
              <span>{isMeasuring ? 'Measuring…' : 'Exact Est.'}</span>
            </button>
          )}

          <select
            className="sort-select"
            value={sortBy}
            disabled={isCompressing || items.length < 2}
            onChange={(e) => onSortChange(e.target.value)}
            aria-label={`Sort ${title}`}
          >
            <option value="manual">Manual</option>
            <option value="date-desc">Newest</option>
            <option value="date-asc">Oldest</option>
            <option value="name-asc">Name A→Z</option>
            <option value="name-desc">Name Z→A</option>
            <option value="size-desc">Largest</option>
            <option value="size-asc">Smallest</option>
          </select>
        </div>

        {items.length > 0 && (
          <div className="panel__stats mono">
            <span>{formatBytes(totalOriginal)}</span>
            <span>→</span>
            <strong>
              {hasEstimates ? '~' : ''}
              {formatBytes(totalTarget)}
            </strong>
            <span className="saved-summary" style={{ color: totalSavedBytes < 0 ? 'var(--color-warning)' : undefined }}>
              · {hasEstimates ? 'Est. save ' : 'Saved '}
              {totalSavedBytes >= 0 ? formatBytes(totalSavedBytes) : `+${formatBytes(Math.abs(totalSavedBytes))}`}
            </span>
            <span className={`delta-pill ${totalSavedBytes < 0 ? 'delta-pill--warn' : ''}`}>
              {totalSavedBytes >= 0 ? `-${savedPct}%` : `+${Math.abs(savedPct)}%`}
            </span>
          </div>
        )}
      </div>

      <div className="panel__body">
        {items.length === 0 ? (
          <div className="empty-state">
            <div aria-hidden="true">{isVideo ? <Film size={26} /> : <ImageIcon size={26} />}</div>
            <div className="empty-state__title">No {isVideo ? 'videos' : 'images'} added</div>
          </div>
        ) : (
          <VirtualMediaList
            items={items}
            renderRow={(item, idx) => (
              <MediaRow
                key={item.fileId}
                item={item}
                index={idx}
                totalInSection={items.length}
                nowMs={nowMs}
                onToggleDefault={onToggleDefault}
                onChangeSetting={onChangeSetting}
                onMove={onMove}
                onRemove={onRemove}
                onOpenExternal={onOpenExternal}
                onRevealOutput={onRevealOutput}
                onRecompressSingle={onRecompressSingle}
                isCompressing={isCompressing}
              />
            )}
          />
        )}
      </div>
    </section>
  );
}
