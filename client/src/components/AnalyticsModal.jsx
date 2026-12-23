import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { formatBytes, formatDuration } from '../utils/estimateSize.js';

const ORIGIN_LABELS = {
  pc: 'PC',
  adb: 'Android ADB',
  'mtp-temp': 'Windows MTP',
  unknown: 'Other',
};

function formatShortDate(dateKey) {
  const parts = String(dateKey || '').split('-');
  if (parts.length !== 3) return dateKey;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return dateKey;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatTotalTime(ms) {
  if (!ms || ms <= 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return formatDuration(ms);
}

function SettingTable({ title, prefix, rows, icon }) {
  return (
    <div className="analytics-card">
      <div className="analytics-card__head">
        <span className="analytics-card__title">
          {icon}
          <span>{title}</span>
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="analytics-empty-sm">No data yet</div>
      ) : (
        <div className="analytics-table-wrap">
          <table className="analytics-table mono">
            <thead>
              <tr>
                <th>Setting</th>
                <th>Files</th>
                <th>Saved</th>
                <th>Avg Time</th>
                <th>Kept</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.setting}>
                  <td>
                    <strong>
                      {prefix} {r.setting >= 0 ? r.setting : '—'}
                    </strong>
                  </td>
                  <td>{r.count}</td>
                  <td>
                    <div className="analytics-bar-cell">
                      <span className={r.savedPercent > 0 ? 'analytics-pos' : ''}>
                        {r.savedPercent >= 0 ? `-${r.savedPercent}%` : `+${Math.abs(r.savedPercent)}%`}
                      </span>
                      <span className="analytics-muted">{formatBytes(r.savedBytes)}</span>
                    </div>
                  </td>
                  <td className="analytics-muted">{formatDuration(r.avgDurationMs)}</td>
                  <td className="analytics-muted">{r.keptOriginal || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AnalyticsModal({ onClose }) {
  const [mode, setMode] = useState('unique');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAnalytics = useCallback(async (targetMode) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/analytics?mode=${encodeURIComponent(targetMode)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load analytics');
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAnalytics(mode);
  }, [mode, loadAnalytics]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const maxDailySaved = Math.max(1, ...(data?.daily || []).map((d) => Math.max(0, d.savedBytes)));
  const maxFolderSaved = Math.max(1, ...(data?.topFolders || []).map((f) => Math.max(0, f.savedBytes)));
  const totalSavedForSplit = Math.max(
    1,
    Math.max(0, data?.byType?.image?.savedBytes || 0) + Math.max(0, data?.byType?.video?.savedBytes || 0)
  );
  const imgSharePct = Math.round((Math.max(0, data?.byType?.image?.savedBytes || 0) / totalSavedForSplit) * 100);
  const vidSharePct = Math.max(0, 100 - imgSharePct);

  const bias = data?.estimateAccuracy?.avgBiasPct || 0;
  const biasNote =
    data?.estimateAccuracy?.sampleCount === 0
      ? 'No estimate data'
      : Math.abs(bias) < 3
        ? 'Close to actual size'
        : bias > 0
          ? `Files ~${bias}% smaller than est.`
          : `Files ~${Math.abs(bias)}% larger than est.`;

  return (
    <div className="backdrop" onClick={onClose}>
      <div
        className="modal modal--analytics"
        role="dialog"
        aria-modal="true"
        aria-label="Compression analytics"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__header">
          <h3>
            <BarChart3 size={17} aria-hidden="true" />
            <span>Analytics</span>
          </h3>
          <div className="analytics-head-controls">
            <div className="segmented" role="tablist" aria-label="Counting mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'unique'}
                className={`segmented__btn ${mode === 'unique' ? 'segmented__btn--active' : ''}`}
                onClick={() => setMode('unique')}
                title="Counts each file once (latest completed run)"
              >
                <span>Unique Files</span>
                {data?.uniqueFileCount > 0 && (
                  <span className="segmented__count">{data.uniqueFileCount}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'all'}
                className={`segmented__btn ${mode === 'all' ? 'segmented__btn--active' : ''}`}
                onClick={() => setMode('all')}
                title="Includes re-compressed attempts across all runs"
              >
                <span>All Runs</span>
                {data?.allCompletedCount > 0 && (
                  <span className="segmented__count">{data.allCompletedCount}</span>
                )}
              </button>
            </div>

            <button
              type="button"
              className="icon-btn"
              disabled={loading}
              onClick={() => loadAnalytics(mode)}
              aria-label="Refresh analytics"
              title="Refresh"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
            </button>

            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close analytics">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="modal__body analytics-body">
          {error && (
            <div className="inline-banner inline-banner--error" style={{ margin: 0 }}>
              <span>{error}</span>
            </div>
          )}

          {loading && !data ? (
            <div className="empty-state" style={{ minHeight: 280 }}>
              <Loader2 size={24} className="spin" aria-hidden="true" />
              <span className="empty-state__sub">Calculating analytics…</span>
            </div>
          ) : !data || data.totals.count === 0 ? (
            <div className="empty-state" style={{ minHeight: 280 }}>
              <BarChart3 size={28} aria-hidden="true" />
              <div className="empty-state__title">No completed compressions yet</div>
              <div className="empty-state__sub">Compress files to start tracking savings and trends.</div>
            </div>
          ) : (
            <>
              {data.duplicateCount > 0 && mode === 'unique' && (
                <div className="analytics-note">
                  Deduplicated <strong>{data.duplicateCount}</strong> re-compressed file attempt(s) — showing latest result per file.
                </div>
              )}

              {/* Headline KPIs */}
              <div className="analytics-kpis">
                <div className="analytics-kpi">
                  <div className="analytics-kpi__label">Total Space Saved</div>
                  <div className="analytics-kpi__value mono" style={{ color: 'var(--color-success)' }}>
                    {formatBytes(data.totals.savedBytes)}
                    <span className="delta-pill">
                      {data.totals.savedPercent >= 0
                        ? `-${data.totals.savedPercent}%`
                        : `+${Math.abs(data.totals.savedPercent)}%`}
                    </span>
                  </div>
                  <div className="analytics-kpi__sub mono">
                    {formatBytes(data.totals.originalBytes)} → {formatBytes(data.totals.compressedBytes)}
                  </div>
                </div>

                <div className="analytics-kpi">
                  <div className="analytics-kpi__label">Files Compressed</div>
                  <div className="analytics-kpi__value mono">{data.totals.count.toLocaleString()}</div>
                  <div className="analytics-kpi__sub">
                    {data.byType.image.count} photo(s) · {data.byType.video.count} video(s)
                    {data.totals.keptOriginal > 0 ? ` · ${data.totals.keptOriginal} kept original` : ''}
                    {data.failedFileCount > 0 ? ` · ${data.failedFileCount} failed` : ''}
                  </div>
                </div>

                <div className="analytics-kpi">
                  <div className="analytics-kpi__label">Total Run Time</div>
                  <div className="analytics-kpi__value mono">{formatTotalTime(data.runs.totalWallClockMs)}</div>
                  <div className="analytics-kpi__sub">
                    {data.runs.completed} done
                    {data.runs.cancelled > 0 ? ` · ${data.runs.cancelled} cancelled` : ''}
                    {data.runs.interrupted > 0 ? ` · ${data.runs.interrupted} interrupted` : ''}
                  </div>
                </div>

                <div className="analytics-kpi">
                  <div className="analytics-kpi__label">Estimate Accuracy</div>
                  <div className="analytics-kpi__value mono">
                    ±{data.estimateAccuracy.meanAbsErrorPct}%
                    <span className="analytics-kpi__chip">
                      {data.estimateAccuracy.within10PctShare}% within 10%
                    </span>
                  </div>
                  <div className="analytics-kpi__sub">{biasNote}</div>
                </div>
              </div>

              {/* Daily Savings Chart */}
              {data.daily.length > 0 && (
                <div className="analytics-card">
                  <div className="analytics-card__head">
                    <span className="analytics-card__title">Space Saved by Day</span>
                    <span className="analytics-muted mono">{data.daily.length} active day(s)</span>
                  </div>
                  <div className="analytics-daily">
                    {data.daily.map((d) => {
                      const heightPct = d.savedBytes > 0
                        ? Math.max(8, Math.round((d.savedBytes / maxDailySaved) * 100))
                        : 4;
                      const tip = `${formatShortDate(d.date)}: ${d.count} file(s), ${formatBytes(d.originalBytes)} → ${formatBytes(d.compressedBytes)} (Saved ${formatBytes(d.savedBytes)}, -${d.savedPercent}%)`;
                      return (
                        <div key={d.date} className="analytics-daily__col" title={tip}>
                          <span className="analytics-daily__val mono">{formatBytes(d.savedBytes)}</span>
                          <div className="analytics-daily__track">
                            <div className="analytics-daily__bar" style={{ height: `${heightPct}%` }} />
                          </div>
                          <span className="analytics-daily__date">{formatShortDate(d.date)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Media Split & Source Breakdown */}
              <div className="analytics-grid-2">
                <div className="analytics-card">
                  <div className="analytics-card__head">
                    <span className="analytics-card__title">Photos vs Videos</span>
                  </div>
                  <div className="analytics-split-bar" aria-label={`Photos ${imgSharePct}%, Videos ${vidSharePct}% of space saved`}>
                    <div className="analytics-split-bar__img" style={{ width: `${imgSharePct}%` }} />
                    <div className="analytics-split-bar__vid" style={{ width: `${vidSharePct}%` }} />
                  </div>
                  <div className="analytics-type-rows">
                    <div className="analytics-type-row">
                      <span className="analytics-type-row__label">
                        <span className="analytics-swatch analytics-swatch--img" />
                        <ImageIcon size={14} aria-hidden="true" />
                        <span>Images ({data.byType.image.count})</span>
                      </span>
                      <span className="mono analytics-type-row__val">
                        {formatBytes(data.byType.image.savedBytes)}{' '}
                        <span className="analytics-pos">-{data.byType.image.savedPercent}%</span>
                      </span>
                    </div>
                    <div className="analytics-type-row">
                      <span className="analytics-type-row__label">
                        <span className="analytics-swatch analytics-swatch--vid" />
                        <Film size={14} aria-hidden="true" />
                        <span>Videos ({data.byType.video.count})</span>
                      </span>
                      <span className="mono analytics-type-row__val">
                        {formatBytes(data.byType.video.savedBytes)}{' '}
                        <span className="analytics-pos">-{data.byType.video.savedPercent}%</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="analytics-card">
                  <div className="analytics-card__head">
                    <span className="analytics-card__title">By Source</span>
                  </div>
                  <div className="analytics-bars">
                    {data.byOrigin.map((o) => {
                      const pct = data.totals.savedBytes > 0
                        ? Math.max(4, Math.round((Math.max(0, o.savedBytes) / data.totals.savedBytes) * 100))
                        : 0;
                      return (
                        <div key={o.origin} className="analytics-bar-row">
                          <div className="analytics-bar-row__top">
                            <span>{ORIGIN_LABELS[o.origin] || o.origin}</span>
                            <span className="mono">
                              {o.count} file(s) · {formatBytes(o.savedBytes)} (-{o.savedPercent}%)
                            </span>
                          </div>
                          <div className="analytics-hbar">
                            <div className="analytics-hbar__fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Savings by Quality / CRF */}
              <div className="analytics-grid-2">
                <SettingTable
                  title="Images by Quality"
                  prefix="Q"
                  rows={data.bySetting.image}
                  icon={<ImageIcon size={14} aria-hidden="true" />}
                />
                <SettingTable
                  title="Videos by CRF"
                  prefix="CRF"
                  rows={data.bySetting.video}
                  icon={<Film size={14} aria-hidden="true" />}
                />
              </div>

              {/* Top Folders */}
              {data.topFolders.length > 0 && (
                <div className="analytics-card">
                  <div className="analytics-card__head">
                    <span className="analytics-card__title">
                      <FolderOpen size={14} aria-hidden="true" />
                      <span>Top Folders by Space Saved</span>
                    </span>
                    {data.otherFolderCount > 0 && (
                      <span className="analytics-muted">+{data.otherFolderCount} more folder(s)</span>
                    )}
                  </div>
                  <div className="analytics-bars">
                    {data.topFolders.map((f) => {
                      const pct = Math.max(4, Math.round((Math.max(0, f.savedBytes) / maxFolderSaved) * 100));
                      return (
                        <div key={f.folder} className="analytics-bar-row">
                          <div className="analytics-bar-row__top">
                            <span className="analytics-folder-name" title={f.folder}>
                              {f.folder}
                              <span className="analytics-muted"> · {f.count} file(s)</span>
                            </span>
                            <span className="mono">
                              <span className="analytics-muted">
                                {formatBytes(f.originalBytes)} → {formatBytes(f.compressedBytes)}
                              </span>{' '}
                              <strong>{formatBytes(f.savedBytes)}</strong>{' '}
                              <span className="analytics-pos">-{f.savedPercent}%</span>
                            </span>
                          </div>
                          <div className="analytics-hbar">
                            <div className="analytics-hbar__fill analytics-hbar__fill--green" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Biggest Individual Savers */}
              {data.topSavers.length > 0 && (
                <div className="analytics-card">
                  <div className="analytics-card__head">
                    <span className="analytics-card__title">Biggest Single-File Savings</span>
                  </div>
                  <div className="analytics-table-wrap">
                    <table className="analytics-table mono">
                      <thead>
                        <tr>
                          <th>File</th>
                          <th>Setting</th>
                          <th>Before → After</th>
                          <th>Saved</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.topSavers.map((f, idx) => (
                          <tr key={`${f.folder}-${f.originalName}-${idx}`}>
                            <td>
                              <div className="analytics-file-cell">
                                <strong title={f.originalName}>{f.originalName}</strong>
                                <span className="analytics-muted">{f.folder}</span>
                              </div>
                            </td>
                            <td className="analytics-muted">
                              {f.mediaType === 'video' ? `CRF ${f.settingValue ?? '—'}` : `Q ${f.settingValue ?? '—'}`}
                            </td>
                            <td className="analytics-muted">
                              {formatBytes(f.originalBytes)} → {formatBytes(f.compressedBytes)}
                            </td>
                            <td>
                              <strong className="analytics-pos">{formatBytes(f.savedBytes)}</strong>{' '}
                              <span className="analytics-muted">(-{f.savedPercent}%)</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {data.runs.total >= (data.maxHistoryJobs || 100) && (
                <div className="analytics-footer-note">
                  Based on the latest {data.maxHistoryJobs || 100} saved runs.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
