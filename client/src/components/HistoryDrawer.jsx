import { useEffect } from 'react';
import { FolderOpen, History, X } from 'lucide-react';
import { formatBytes, formatDuration, calcSavedPercent } from '../utils/estimateSize.js';

function summarizeJob(job) {
  const files = Array.isArray(job.files) ? job.files : [];
  const completedFiles = files.filter(
    (f) => f.status === 'completed' && f.originalBytes > 0 && typeof f.compressedBytes === 'number'
  );
  const totalOriginal = completedFiles.reduce((acc, f) => acc + f.originalBytes, 0);
  const totalCompressed = completedFiles.reduce((acc, f) => acc + f.compressedBytes, 0);
  const savedBytes = Math.max(0, totalOriginal - totalCompressed);
  const savedPct = calcSavedPercent(totalOriginal, totalCompressed);
  const status = job.status === 'completed' ? 'completed' : job.status === 'cancelled' ? 'cancelled' : 'interrupted';

  return {
    totalFiles: files.length,
    completedCount: completedFiles.length,
    totalOriginal,
    totalCompressed,
    savedBytes,
    savedPct,
    status,
  };
}

export function HistoryDrawer({ jobs, onClose, onOpenOutput }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Compression history"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer__header">
          <h3>
            <History size={16} aria-hidden="true" />
            <span>Run History</span>
          </h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close history">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer__body">
          {jobs.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__title">No runs yet</div>
              <div className="empty-state__sub">
                Completed runs will appear here.
              </div>
            </div>
          ) : (
            jobs.map((job) => {
              const s = summarizeJob(job);
              return (
                <div key={job.jobId} className="history-card">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <strong>
                        {s.completedCount}/{s.totalFiles} file(s)
                      </strong>
                      {s.completedCount > 0 ? (
                        <span className="delta-pill">-{s.savedPct}%</span>
                      ) : null}
                      {s.status !== 'completed' && (
                        <span className={`status-chip ${s.status === 'cancelled' ? 'status-chip--modified' : 'status-chip--failed'}`}>
                          {s.status === 'cancelled' ? 'Cancelled' : 'Interrupted'}
                        </span>
                      )}
                    </div>
                    <div
                      className="mono"
                      style={{ fontSize: '0.73rem', color: 'var(--color-text-secondary)', marginTop: 3 }}
                    >
                      {s.completedCount > 0
                        ? `${formatBytes(s.totalOriginal)} → ${formatBytes(s.totalCompressed)} · Save ${formatBytes(s.savedBytes)} · ${formatDuration(job.totalDurationMs)}`
                        : 'No files completed'}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 2 }}>
                      {new Date(job.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {s.completedCount > 0 && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={onOpenOutput}
                    >
                      <FolderOpen size={13} aria-hidden="true" />
                      <span>Open</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
