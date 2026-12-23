import {
  ArrowDownToLine,
  FilePlus2,
  FolderPlus,
  Loader2,
  Smartphone,
} from 'lucide-react';

export function ImportStrip({
  onPathsSelected,
  onOpenAdb,
  isInspecting,
  inspectProgress,
  isDraggingOver = false,
}) {
  const handlePickFiles = async () => {
    if (isInspecting || !window.electronAPI?.pickFiles) return;
    const paths = await window.electronAPI.pickFiles();
    if (paths.length > 0) onPathsSelected(paths);
  };

  const handlePickFolder = async () => {
    if (isInspecting || !window.electronAPI?.pickFolder) return;
    const paths = await window.electronAPI.pickFolder();
    if (paths.length > 0) onPathsSelected(paths);
  };

  const total = inspectProgress?.total || 0;
  const processed = inspectProgress?.processed || 0;
  const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  return (
    <section
      className={`import-strip ${isDraggingOver ? 'import-strip--drag' : ''} ${isInspecting ? 'import-strip--busy' : ''}`}
      aria-label="Add media"
    >
      <div className="import-strip__info">
        <div className="import-strip__icon" aria-hidden="true">
          {isInspecting ? <Loader2 size={18} className="spin" /> : <ArrowDownToLine size={18} />}
        </div>
        <div>
          <div className="import-strip__title">
            {isInspecting
              ? total > 0
                ? `Adding ${processed} of ${total}…`
                : 'Preparing dropped files…'
              : 'Drop photos, videos, or folders anywhere'}
          </div>
          <div className="import-strip__sub">
            {isInspecting
              ? total > 0
                ? 'Reading file details and previews'
                : 'Scanning folder and staging phone files'
              : 'JPG, PNG, WebP · MP4, MOV, MKV, AVI'}
          </div>
        </div>
      </div>

      <div className="import-strip__actions">
        <button
          type="button"
          className="btn btn--secondary"
          disabled={isInspecting}
          onClick={handlePickFiles}
        >
          <FilePlus2 size={15} aria-hidden="true" />
          <span>Add Files</span>
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={isInspecting}
          onClick={handlePickFolder}
        >
          <FolderPlus size={15} aria-hidden="true" />
          <span>Add Folder</span>
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={isInspecting}
          onClick={onOpenAdb}
        >
          <Smartphone size={15} aria-hidden="true" />
          <span>Phone</span>
        </button>
      </div>

      {isInspecting && (
        <div className="import-strip__progress" role="progressbar" aria-valuenow={total > 0 ? pct : undefined} aria-valuemin={0} aria-valuemax={100}>
          <div
            className={`import-strip__progress-fill ${total > 0 ? '' : 'import-strip__progress-fill--indeterminate'}`}
            style={total > 0 ? { width: `${pct}%` } : undefined}
          />
        </div>
      )}
    </section>
  );
}
