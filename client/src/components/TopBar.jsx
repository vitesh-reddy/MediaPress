import { BarChart3, FolderOpen, History, Smartphone } from 'lucide-react';

export function TopBar({
  outputRoot,
  adbDevices,
  adbStatus,
  onOpenOutput,
  onOpenAnalytics,
  onOpenHistory,
  onOpenAdb,
}) {
  const connected = adbDevices.filter((d) => d.state === 'device');
  const hasPhone = connected.length > 0;

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand__mark" aria-hidden="true">MP</div>
        <h1 className="brand__name">MediaPress</h1>
      </div>

      <div className="topbar__actions">
        <button
          type="button"
          className={`device-pill ${hasPhone ? 'device-pill--connected' : ''}`}
          onClick={onOpenAdb}
          aria-label="Open Android phone browser"
          title={
            hasPhone
              ? `${connected[0].model} connected`
              : adbStatus?.available
                ? 'No authorized phone detected'
                : 'ADB unavailable'
          }
        >
          <span className="device-pill__dot" aria-hidden="true" />
          <Smartphone size={14} aria-hidden="true" />
          <span>{hasPhone ? connected[0].model : 'Phone'}</span>
        </button>

        <button
          type="button"
          className="btn btn--secondary"
          onClick={onOpenOutput}
          aria-label="Open output folder"
          title={outputRoot}
        >
          <FolderOpen size={15} aria-hidden="true" />
          <span>Output</span>
        </button>

        <button
          type="button"
          className="btn btn--secondary"
          onClick={onOpenAnalytics}
          aria-label="Open compression analytics"
        >
          <BarChart3 size={15} aria-hidden="true" />
          <span>Analytics</span>
        </button>

        <button
          type="button"
          className="btn btn--secondary"
          onClick={onOpenHistory}
          aria-label="Open run history"
        >
          <History size={15} aria-hidden="true" />
          <span>History</span>
        </button>
      </div>
    </header>
  );
}
