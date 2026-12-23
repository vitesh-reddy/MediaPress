import { useEffect } from 'react';
import { CheckCircle2, FolderOpen, X } from 'lucide-react';

export function CopyBackResultModal({ outcome, onClose, onOpenOutput }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!outcome) return null;
  const { summary, results = [], rescanResults = [] } = outcome;

  return (
    <div className="backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Copy Back summary"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__header">
          <h3>
            <CheckCircle2 size={17} color="var(--color-success)" aria-hidden="true" />
            <span>Copy Back Complete</span>
          </h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close summary">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="modal__body">
          <div className="summary-grid">
            <div className="stat-box">
              <div className="stat-box__num mono" style={{ color: 'var(--color-success)' }}>
                {summary.replaced}
              </div>
              <div className="stat-box__label">Replaced</div>
            </div>
            <div className="stat-box">
              <div className="stat-box__num mono" style={{ color: 'var(--color-info)' }}>
                {summary.discardedOld}
              </div>
              <div className="stat-box__label">Old Format Deleted</div>
            </div>
            <div className="stat-box">
              <div className="stat-box__num mono" style={{ color: 'var(--color-warning)' }}>
                {summary.manualMtp}
              </div>
              <div className="stat-box__label">Manual MTP</div>
            </div>
            <div className="stat-box">
              <div className="stat-box__num mono" style={{ color: summary.failed ? 'var(--color-danger)' : 'var(--color-text-secondary)' }}>
                {summary.failed}
              </div>
              <div className="stat-box__label">Failed</div>
            </div>
          </div>

          {summary.outputFolderDeleted && (
            <div className="inline-banner inline-banner--success" style={{ margin: 0 }}>
              Temporary Compressed Files folder removed.
            </div>
          )}

          {rescanResults.length > 0 && (
            <div className="inline-banner inline-banner--info" style={{ margin: 0 }}>
              Phone gallery refreshed.
            </div>
          )}

          {summary.manualMtp > 0 && (
            <div className="inline-banner inline-banner--warning" style={{ margin: 0 }}>
              <span>
                {summary.manualMtp} MTP item(s) kept in Compressed Files for manual copy back.
              </span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {results.map((r) => (
              <div key={r.fileId} className="result-item">
                <div style={{ minWidth: 0 }}>
                  <strong>{r.originalName}</strong>
                  <div className="result-item__sub mono">
                    {r.status === 'replaced'
                      ? `${r.destPath}${r.discardedOldPath ? ` (removed ${r.discardedOldPath})` : ''}`
                      : r.reason || r.status}
                  </div>
                </div>
                <span
                  className={`status-chip ${
                    r.status === 'replaced'
                      ? 'status-chip--completed'
                      : r.status === 'manual-mtp'
                        ? 'status-chip--modified'
                        : r.status === 'failed'
                          ? 'status-chip--failed'
                          : 'status-chip--idle'
                  }`}
                >
                  {r.status === 'replaced'
                    ? r.method === 'adb-push'
                      ? 'Pushed'
                      : 'Replaced'
                    : r.status === 'manual-mtp'
                      ? 'Manual MTP'
                      : r.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="modal__footer">
          <button type="button" className="btn btn--secondary" onClick={onOpenOutput}>
            <FolderOpen size={14} aria-hidden="true" />
            <span>Open Compressed Folder</span>
          </button>
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
