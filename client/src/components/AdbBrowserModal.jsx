import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  Film,
  Folder,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';
import { formatBytes } from '../utils/estimateSize.js';

export function AdbBrowserModal({ onClose, onPulled, onRefreshStatus, adbStatus, devices }) {
  const readyDevices = devices.filter((d) => d.state === 'device');
  const [selectedSerial, setSelectedSerial] = useState(readyDevices[0]?.serial || '');
  const [currentPath, setCurrentPath] = useState('/sdcard');
  const [entries, setEntries] = useState([]);
  const [selectedPaths, setSelectedPaths] = useState(() => new Set());
  const [loading, setLoading] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!selectedSerial && readyDevices[0]?.serial) {
      setSelectedSerial(readyDevices[0].serial);
    }
  }, [readyDevices, selectedSerial]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !pulling) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pulling]);

  const loadDir = async (serial, targetPath) => {
    if (!serial) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/adb/ls?serial=${encodeURIComponent(serial)}&path=${encodeURIComponent(targetPath)}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to read phone directory');
      setCurrentPath(data.path || targetPath);
      setEntries(data.entries || []);
      setSelectedPaths(new Set());
    } catch (err) {
      setError(err.message);
      setEntries([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedSerial) loadDir(selectedSerial, currentPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSerial]);

  const goUp = () => {
    if (currentPath === '/' || currentPath === '/sdcard') return;
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    const next = parts.length === 0 ? '/sdcard' : `/${parts.join('/')}`;
    loadDir(selectedSerial, next);
  };

  const toggleSelect = (p) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const handlePull = async () => {
    const targets = selectedPaths.size > 0 ? Array.from(selectedPaths) : [currentPath];
    setPulling(true);
    setError('');
    try {
      const res = await fetch('/api/adb/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serial: selectedSerial, remotePaths: targets }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to pull from phone');
      onPulled(data);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setPulling(false);
    }
  };

  return (
    <div className="backdrop" onClick={() => !pulling && onClose()}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Browse Android phone via ADB"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__header">
          <h3>
            <Smartphone size={17} aria-hidden="true" />
            <span>Browse Android Phone (ADB)</span>
          </h3>
          <button
            type="button"
            className="icon-btn"
            disabled={pulling}
            onClick={onClose}
            aria-label="Close ADB browser"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="modal__body">
          {adbStatus?.warning && (
            <div className="inline-banner inline-banner--warning" style={{ margin: 0 }}>
              <div className="inline-banner__text">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{adbStatus.warning}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="inline-banner inline-banner--error" style={{ margin: 0 }}>
              <span>{error}</span>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select
              className="sort-select"
              style={{ flex: 1 }}
              value={selectedSerial}
              onChange={(e) => setSelectedSerial(e.target.value)}
              disabled={readyDevices.length === 0 || pulling}
              aria-label="Select Android device"
            >
              {readyDevices.length === 0 ? (
                <option value="">No authorized Android device detected</option>
              ) : (
                readyDevices.map((d) => (
                  <option key={d.serial} value={d.serial}>
                    {d.model} ({d.serial})
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={pulling}
              onClick={onRefreshStatus}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>

          {devices.some((d) => d.state === 'unauthorized') && (
            <div className="inline-banner inline-banner--info" style={{ margin: 0 }}>
              Unlock your phone and tap &ldquo;Allow USB debugging&rdquo;, then click Refresh.
            </div>
          )}

          {selectedSerial && (
            <>
              <div className="adb-path-bar">
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 26, height: 26 }}
                  disabled={currentPath === '/sdcard' || loading || pulling}
                  onClick={goUp}
                  aria-label="Parent folder"
                >
                  <ArrowLeft size={13} aria-hidden="true" />
                </button>
                <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {currentPath}
                </span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={loading || pulling}
                  onClick={() => loadDir(selectedSerial, currentPath)}
                >
                  Reload
                </button>
              </div>

              {loading ? (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <Loader2 size={22} className="spin" aria-hidden="true" />
                  <span className="empty-state__sub">Reading phone directory…</span>
                </div>
              ) : entries.length === 0 ? (
                <div className="empty-state" style={{ minHeight: 140 }}>
                  <span className="empty-state__sub">No folders or supported media files here.</span>
                </div>
              ) : (
                <div className="adb-list">
                  {entries.map((entry) => {
                    const checked = selectedPaths.has(entry.path);
                    const isVideo = /\.(mp4|mov|mkv|avi)$/i.test(entry.name);
                    return (
                      <div key={entry.path} className="adb-entry">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(entry.path)}
                          aria-label={`Select ${entry.name}`}
                          style={{ accentColor: 'var(--color-accent)' }}
                        />
                        {entry.isDir ? (
                          <Folder size={15} color="var(--color-accent)" aria-hidden="true" />
                        ) : isVideo ? (
                          <Film size={15} color="var(--color-info)" aria-hidden="true" />
                        ) : (
                          <ImageIcon size={15} color="var(--color-text-secondary)" aria-hidden="true" />
                        )}
                        <button
                          type="button"
                          className="adb-entry__name"
                          onClick={() =>
                            entry.isDir ? loadDir(selectedSerial, entry.path) : toggleSelect(entry.path)
                          }
                        >
                          {entry.name}
                        </button>
                        <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--color-text-secondary)' }}>
                          {entry.isDir ? 'Folder' : formatBytes(entry.size)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        <div className="modal__footer">
          <button type="button" className="btn btn--ghost" disabled={pulling} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!selectedSerial || pulling || loading}
            onClick={handlePull}
          >
            {pulling ? (
              <>
                <Loader2 size={14} className="spin" aria-hidden="true" />
                <span>Pulling…</span>
              </>
            ) : (
              <>
                <Download size={14} aria-hidden="true" />
                <span>
                  {selectedPaths.size > 0
                    ? `Pull Selected (${selectedPaths.size})`
                    : 'Pull Folder'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
