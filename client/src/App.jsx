import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, ArrowDownToLine, X } from 'lucide-react';
import { TopBar } from './components/TopBar.jsx';
import { ImportStrip } from './components/ImportStrip.jsx';
import { MediaSection } from './components/MediaSection.jsx';
import { ActionDock } from './components/ActionDock.jsx';
import { AdbBrowserModal } from './components/AdbBrowserModal.jsx';
import { CopyBackResultModal } from './components/CopyBackResultModal.jsx';
import { HistoryDrawer } from './components/HistoryDrawer.jsx';
import { AnalyticsModal } from './components/AnalyticsModal.jsx';
import { IMAGE_BOUNDS, VIDEO_BOUNDS } from './utils/estimateSize.js';
import {
  computeExpectedBytes,
  moveItemInGroup,
  sortGroupItems,
  applySectionDefault,
  resetSectionDefaults,
  toggleFileDefault,
  updateFileSetting,
  getCompressionActionState,
  getCopyBackTargets,
} from './utils/fileState.js';
import { computeBatchEta } from './utils/estimateEta.js';

function safeParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default function App() {
  const [files, setFiles] = useState([]);
  const [viewMode, setViewMode] = useState('split');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'modified' | 'failed'
  const [defaultImageQ, setDefaultImageQ] = useState(IMAGE_BOUNDS.defaultVal);
  const [defaultVideoCrf, setDefaultVideoCrf] = useState(VIDEO_BOUNDS.defaultVal);
  const [imageSort, setImageSort] = useState('manual');
  const [videoSort, setVideoSort] = useState('manual');

  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectProgress, setInspectProgress] = useState({ processed: 0, total: 0 });
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [measuringType, setMeasuringType] = useState(''); // '' | 'image' | 'video'
  const [isCompressing, setIsCompressing] = useState(false);
  const [isCopyingBack, setIsCopyingBack] = useState(false);
  const [confirmCopyBack, setConfirmCopyBack] = useState(false);
  const [activeJobId, setActiveJobId] = useState(null);
  const [batchStartMs, setBatchStartMs] = useState(null);
  const [batchTotalCount, setBatchTotalCount] = useState(0);
  const [batchDoneCount, setBatchDoneCount] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [jobSummary, setJobSummary] = useState(null);

  const [stagingRoot, setStagingRoot] = useState('');
  const [outputRoot, setOutputRoot] = useState('');
  const stagingRootRef = useRef('');
  const [imageConcurrency, setImageConcurrency] = useState(6);
  const [adbStatus, setAdbStatus] = useState(null);
  const [adbDevices, setAdbDevices] = useState([]);

  const [showHistory, setShowHistory] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [historyJobs, setHistoryJobs] = useState([]);
  const [showAdbModal, setShowAdbModal] = useState(false);
  const [copyBackOutcome, setCopyBackOutcome] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const defaultImageRef = useRef(defaultImageQ);
  const defaultVideoRef = useRef(defaultVideoCrf);
  const filesRef = useRef(files);
  const inspectEsRef = useRef(null);
  const compressEsRef = useRef(null);
  const filterInputRef = useRef(null);
  const dragDepthRef = useRef(0);
  defaultImageRef.current = defaultImageQ;
  defaultVideoRef.current = defaultVideoCrf;
  filesRef.current = files;

  useEffect(() => {
    return () => {
      inspectEsRef.current?.close();
      compressEsRef.current?.close();
    };
  }, []);

  const refreshAdbStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/adb/status');
      const data = await res.json();
      setAdbStatus(data.adb || null);
      setAdbDevices(data.devices || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        if (d.stagingRoot) {
          setStagingRoot(d.stagingRoot);
          stagingRootRef.current = d.stagingRoot;
        }
        if (d.outputRoot) setOutputRoot(d.outputRoot);
        if (d.imageConcurrency > 0) setImageConcurrency(d.imageConcurrency);
        if (d.defaults?.imageQuality) setDefaultImageQ(d.defaults.imageQuality);
        if (d.defaults?.videoCrf) setDefaultVideoCrf(d.defaults.videoCrf);
      })
      .catch(() => {});
    refreshAdbStatus();
  }, [refreshAdbStatus]);

  useEffect(() => {
    if (!isCompressing) return;
    const id = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(id);
  }, [isCompressing]);

  // Ctrl+F focuses filter box; Escape clears filter or dismisses confirm dialog
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (files.length > 0) {
          e.preventDefault();
          filterInputRef.current?.focus();
        }
      } else if (e.key === 'Escape' && confirmCopyBack) {
        setConfirmCopyBack(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [files.length, confirmCopyBack]);

  const appendIncomingFiles = useCallback((rawList) => {
    if (!Array.isArray(rawList) || rawList.length === 0) return;
    setFiles((prev) => {
      const existingIds = new Set(prev.map((p) => p.fileId));
      const additions = [];
      for (const f of rawList) {
        if (existingIds.has(f.fileId)) continue;
        const secDef = f.mediaType === 'image' ? defaultImageRef.current : defaultVideoRef.current;
        additions.push({
          ...f,
          useDefault: true,
          settingValue: secDef,
          expectedBytes: computeExpectedBytes(f, secDef),
          status: 'idle',
          progress: 0,
          durationMs: 0,
        });
      }
      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
  }, []);

  const handlePathsSelected = useCallback(
    async (paths) => {
      setErrorMsg('');
      setNoticeMsg('');
      setIsInspecting(true);
      setInspectProgress({ processed: 0, total: 0 });
      setJobSummary(null);

      try {
        const res = await fetch('/api/inspect-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to scan paths');
        if (data.stagingRoot) {
          setStagingRoot(data.stagingRoot);
          stagingRootRef.current = data.stagingRoot;
        }
        if (data.outputRoot) setOutputRoot(data.outputRoot);

        inspectEsRef.current?.close();
        const es = new EventSource(`/api/inspect/${data.inspectId}/events`);
        inspectEsRef.current = es;

        es.addEventListener('inspect-start', (e) => {
          const payload = safeParseJson(e.data);
          if (!payload) return;
          setInspectProgress({ processed: 0, total: payload.total || 0 });
        });

        es.addEventListener('inspect-chunk', (e) => {
          const payload = safeParseJson(e.data);
          if (!payload) return;
          appendIncomingFiles(payload.files || []);
          setInspectProgress({ processed: payload.processed || 0, total: payload.total || 0 });
        });

        es.addEventListener('inspect-complete', (e) => {
          const payload = safeParseJson(e.data);
          setIsInspecting(false);
          const notes = [];
          if (payload?.stagedCount > 0) {
            const loc = payload.stagingRoot || stagingRootRef.current || 'staging folder';
            notes.push(`Staged ${payload.stagedCount} MTP file(s) in ${loc}`);
          }
          if (payload?.skipped?.length > 0) {
            notes.push(`Skipped ${payload.skipped.length} unsupported or empty file(s)`);
          }
          if (notes.length > 0) setNoticeMsg(notes.join(' · '));
          es.close();
          if (inspectEsRef.current === es) inspectEsRef.current = null;
        });

        es.addEventListener('inspect-error', (e) => {
          const payload = safeParseJson(e.data);
          setErrorMsg(payload?.error || 'Scan failed');
          setIsInspecting(false);
          es.close();
          if (inspectEsRef.current === es) inspectEsRef.current = null;
        });

        es.onerror = () => {
          setIsInspecting(false);
          es.close();
          if (inspectEsRef.current === es) inspectEsRef.current = null;
        };
      } catch (err) {
        setErrorMsg(err.message);
        setIsInspecting(false);
      }
    },
    [appendIncomingFiles]
  );

  const handleAdbPulled = useCallback(
    (data) => {
      if (data.stagingRoot) {
        setStagingRoot(data.stagingRoot);
        stagingRootRef.current = data.stagingRoot;
      }
      if (data.outputRoot) setOutputRoot(data.outputRoot);
      appendIncomingFiles(data.files || []);
      const notes = [`Imported ${(data.files || []).length} file(s) from phone`];
      if (data.skipped?.length > 0) notes.push(`Skipped ${data.skipped.length}`);
      if (data.errors?.length > 0) notes.push(`${data.errors.length} error(s)`);
      setNoticeMsg(notes.join(' · '));
      setJobSummary(null);
    },
    [appendIncomingFiles]
  );

  // Window-wide drag-and-drop so files can be dropped anywhere in the app with instant visual feedback
  useEffect(() => {
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');

    const onDragEnter = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      if (!showAdbModal && !showAnalytics) setIsDraggingOver(true);
    };

    const onDragOver = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = isInspecting || isCompressing ? 'none' : 'copy';
      }
    };

    const onDragLeave = (e) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDraggingOver(false);
    };

    const onDragEnd = () => {
      dragDepthRef.current = 0;
      setIsDraggingOver(false);
    };

    const onDrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingOver(false);
      if (showAdbModal || showAnalytics) return;
      if (isInspecting || isCompressing) {
        setNoticeMsg('Please wait for the current task to finish before adding more files.');
        return;
      }

      const droppedFiles = Array.from(e.dataTransfer?.files || []);
      const paths = droppedFiles
        .map((f) => (window.electronAPI?.getPathForFile ? window.electronAPI.getPathForFile(f) : f.path))
        .filter(Boolean);

      if (paths.length > 0) {
        handlePathsSelected(paths);
      } else {
        setErrorMsg('Could not read the dropped file path. Try Add Files or Add Folder instead.');
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragend', onDragEnd);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragend', onDragEnd);
      window.removeEventListener('drop', onDrop);
    };
  }, [handlePathsSelected, isInspecting, isCompressing, showAdbModal, showAnalytics]);

  const loadHistory = async () => {
    try {
      const res = await fetch('/api/history?limit=1000');
      const data = await res.json();
      setHistoryJobs(data.jobs || []);
    } catch {
      // ignore
    }
  };

  const handleOpenHistory = () => {
    setShowHistory(true);
    loadHistory();
  };

  const handleOpenExternal = useCallback(async (filePath) => {
    if (!window.electronAPI?.openFile) return;
    const res = await window.electronAPI.openFile(filePath);
    if (res && !res.ok) setErrorMsg(`Could not open file: ${res.error}`);
  }, []);

  const handleRevealOutput = useCallback((targetPath) => {
    window.electronAPI?.openOutput(targetPath);
  }, []);

  const handleOpenOutputDir = useCallback(() => {
    window.electronAPI?.openOutput();
  }, []);

  const handleChangeSectionDefault = useCallback((mediaType, nextDefault) => {
    if (mediaType === 'image') setDefaultImageQ(nextDefault);
    else setDefaultVideoCrf(nextDefault);
    setFiles((prev) => applySectionDefault(prev, mediaType, nextDefault));
  }, []);

  const handleResetSectionDefaults = useCallback((mediaType) => {
    const sectionDefault = mediaType === 'image' ? defaultImageRef.current : defaultVideoRef.current;
    setFiles((prev) => resetSectionDefaults(prev, mediaType, sectionDefault));
  }, []);

  const handleToggleDefault = useCallback((fileId, useDefault) => {
    setFiles((prev) => {
      const target = prev.find((f) => f.fileId === fileId);
      if (!target) return prev;
      const sectionDefault = target.mediaType === 'image' ? defaultImageRef.current : defaultVideoRef.current;
      return toggleFileDefault(prev, fileId, useDefault, sectionDefault);
    });
  }, []);

  const handleChangeSetting = useCallback((fileId, nextValue) => {
    setFiles((prev) => updateFileSetting(prev, fileId, nextValue));
  }, []);

  const handleMoveItem = useCallback((fileId, direction) => {
    setFiles((prev) => {
      const target = prev.find((f) => f.fileId === fileId);
      if (target) {
        if (target.mediaType === 'image') setImageSort('manual');
        else setVideoSort('manual');
      }
      return moveItemInGroup(prev, fileId, direction);
    });
  }, []);

  const handleSortSection = useCallback((mediaType, sortBy) => {
    if (mediaType === 'image') setImageSort(sortBy);
    else setVideoSort(sortBy);
    setFiles((prev) => sortGroupItems(prev, mediaType, sortBy));
  }, []);

  const handleRemoveFile = useCallback(async (fileId) => {
    setFiles((prev) => prev.filter((f) => f.fileId !== fileId));
    await fetch(`/api/staged/${fileId}`, { method: 'DELETE' }).catch(() => {});
  }, []);

  const handleClearAll = async () => {
    const ids = files.map((f) => f.fileId);
    setFiles([]);
    setJobSummary(null);
    setErrorMsg('');
    setNoticeMsg('');
    setSearchQuery('');
    setStatusFilter('all');
    await Promise.all(ids.map((id) => fetch(`/api/staged/${id}`, { method: 'DELETE' }).catch(() => {})));
  };

  const runCompression = useCallback(async (targetFiles) => {
    if (targetFiles.length === 0) return;

    setErrorMsg('');
    setNoticeMsg('');
    setIsCompressing(true);
    const startTs = Date.now();
    setBatchStartMs(startTs);
    setBatchTotalCount(targetFiles.length);
    setBatchDoneCount(0);
    setNowMs(startTs);
    setJobSummary(null);

    const targetIds = new Set(targetFiles.map((f) => f.fileId));
    setFiles((prev) =>
      prev.map((f) =>
        targetIds.has(f.fileId)
          ? { ...f, status: 'pending', progress: 0, durationMs: 0, error: '' }
          : f
      )
    );

    try {
      const res = await fetch('/api/compress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: targetFiles.map((f) => ({
            fileId: f.fileId,
            settingValue: f.settingValue,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start compression');

      if (data.imageConcurrency > 0) setImageConcurrency(data.imageConcurrency);
      setActiveJobId(data.jobId);
      compressEsRef.current?.close();
      const es = new EventSource(`/api/compress/${data.jobId}/events`);
      compressEsRef.current = es;

      es.addEventListener('file-start', (e) => {
        const payload = safeParseJson(e.data);
        if (!payload) return;
        setFiles((prev) =>
          prev.map((f) =>
            f.fileId === payload.fileId
              ? { ...f, status: 'processing', progress: 2, startedAt: Date.now() }
              : f
          )
        );
      });

      es.addEventListener('file-progress', (e) => {
        const payload = safeParseJson(e.data);
        if (!payload) return;
        setFiles((prev) =>
          prev.map((f) => (f.fileId === payload.fileId ? { ...f, progress: payload.percent } : f))
        );
      });

      es.addEventListener('file-complete', (e) => {
        const payload = safeParseJson(e.data);
        if (!payload) return;
        setBatchDoneCount((c) => c + 1);
        setFiles((prev) =>
          prev.map((f) =>
            f.fileId === payload.fileId
              ? {
                  ...f,
                  status: 'completed',
                  copiedBack: false,
                  keptOriginal: Boolean(payload.keptOriginal),
                  stoppedEarly: Boolean(payload.stoppedEarly),
                  progress: 100,
                  compressedBytes: payload.compressedBytes,
                  savedPercent: payload.savedPercent,
                  durationMs: payload.durationMs,
                  outputPath: payload.outputPath,
                  lastCompressedSetting: payload.settingValue ?? f.settingValue,
                }
              : f
          )
        );
      });

      es.addEventListener('file-error', (e) => {
        const payload = safeParseJson(e.data);
        if (!payload) return;
        setBatchDoneCount((c) => c + 1);
        setFiles((prev) =>
          prev.map((f) =>
            f.fileId === payload.fileId ? { ...f, status: 'failed', error: payload.error } : f
          )
        );
      });

      es.addEventListener('job-complete', (e) => {
        const payload = safeParseJson(e.data);
        if (payload?.cancelled) {
          setFiles((prev) =>
            prev.map((f) =>
              f.status === 'pending' || f.status === 'processing'
                ? {
                    ...f,
                    status: f.lastCompressedSetting !== undefined ? 'modified' : 'idle',
                    progress: 0,
                  }
                : f
            )
          );
          setNoticeMsg('Compression stopped. Completed files were kept.');
        } else if (payload) {
          setJobSummary(payload);
        }
        setActiveJobId(null);
        setIsCompressing(false);
        es.close();
        if (compressEsRef.current === es) compressEsRef.current = null;
      });

      es.onerror = () => {
        setActiveJobId(null);
        setIsCompressing(false);
        es.close();
        if (compressEsRef.current === es) compressEsRef.current = null;
      };
    } catch (err) {
      setErrorMsg(err.message);
      setActiveJobId(null);
      setIsCompressing(false);
    }
  }, []);

  const handleMeasureSection = useCallback(
    async (mediaType) => {
      const targets = files.filter((f) => f.mediaType === mediaType && f.status !== 'completed');
      if (targets.length === 0) return;
      setErrorMsg('');
      setMeasuringType(mediaType);
      try {
        const res = await fetch('/api/estimate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: targets.map((f) => ({
              fileId: f.fileId,
              settingValue: f.settingValue,
            })),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not measure size');

        const map = new Map((data.results || []).map((r) => [r.fileId, r]));
        setFiles((prev) =>
          prev.map((item) => {
            const hit = map.get(item.fileId);
            if (!hit) return item;
            return {
              ...item,
              expectedBytes: hit.expectedBytes,
              measureAnchor: hit.measured
                ? { setting: hit.anchorSetting, bytes: hit.expectedBytes }
                : item.measureAnchor,
            };
          })
        );
      } catch (err) {
        setErrorMsg(err.message);
      } finally {
        setMeasuringType('');
      }
    },
    [files]
  );

  const handleStop = async () => {
    if (!activeJobId) return;
    await fetch(`/api/compress/${activeJobId}/cancel`, { method: 'POST' }).catch(() => {});
  };

  // Filtered view for large batches (search + status filter)
  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((f) => {
      if (statusFilter === 'modified' && f.status !== 'modified') return false;
      if (statusFilter === 'failed' && f.status !== 'failed') return false;
      if (q) {
        const hay = `${f.relativePath || ''} ${f.originalName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [files, searchQuery, statusFilter]);

  const allImages = useMemo(() => files.filter((f) => f.mediaType === 'image'), [files]);
  const allVideos = useMemo(() => files.filter((f) => f.mediaType === 'video'), [files]);
  const visibleImages = useMemo(() => filteredFiles.filter((f) => f.mediaType === 'image'), [filteredFiles]);
  const visibleVideos = useMemo(() => filteredFiles.filter((f) => f.mediaType === 'video'), [filteredFiles]);

  const modifiedCount = useMemo(() => files.filter((f) => f.status === 'modified').length, [files]);
  const failedCount = useMemo(() => files.filter((f) => f.status === 'failed').length, [files]);

  // Auto-reset status filter if the last matching item is removed or resolved
  useEffect(() => {
    if (statusFilter === 'modified' && modifiedCount === 0) setStatusFilter('all');
    if (statusFilter === 'failed' && failedCount === 0) setStatusFilter('all');
  }, [statusFilter, modifiedCount, failedCount]);

  const actionState = useMemo(() => getCompressionActionState(files), [files]);
  const copyBackTargets = useMemo(() => getCopyBackTargets(files), [files]);

  const handlePrimaryAction = () => {
    if (actionState.disabled) return;
    const orderedIds = new Set(actionState.targets.map((t) => t.fileId));
    const orderedTargets = [...allImages, ...allVideos].filter((f) => orderedIds.has(f.fileId));
    runCompression(orderedTargets);
  };

  const handleRecompressSingle = useCallback(
    (fileId) => {
      const item = filesRef.current.find((f) => f.fileId === fileId);
      if (item) runCompression([item]);
    },
    [runCompression]
  );

  const executeConfirmedCopyBack = async () => {
    setConfirmCopyBack(false);
    if (copyBackTargets.length === 0) return;
    setErrorMsg('');
    setIsCopyingBack(true);
    try {
      const res = await fetch('/api/copy-back', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds: copyBackTargets.map((f) => f.fileId) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Copy Back failed');
      setCopyBackOutcome(data);

      setFiles((prev) =>
        prev.map((f) => {
          const hit = (data.results || []).find((r) => r.fileId === f.fileId && r.status === 'replaced');
          if (!hit) return f;
          return {
            ...f,
            copiedBack: true,
            outputPath: '',
            sourcePath: hit.origin === 'pc' && hit.destPath ? hit.destPath : f.sourcePath,
            remoteSourcePath: hit.origin === 'adb' && hit.destPath ? hit.destPath : f.remoteSourcePath,
          };
        })
      );
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsCopyingBack(false);
    }
  };

  const totalOriginal = useMemo(() => files.reduce((acc, f) => acc + f.originalBytes, 0), [files]);
  const totalTarget = useMemo(
    () =>
      files.reduce(
        (acc, f) => acc + (f.status === 'completed' ? f.compressedBytes : f.expectedBytes),
        0
      ),
    [files]
  );
  const hasEstimates = useMemo(() => files.some((f) => f.status !== 'completed'), [files]);

  const liveBatchMs =
    isCompressing && batchStartMs ? Math.max(0, nowMs - batchStartMs) : jobSummary?.totalDurationMs || 0;
  const batchPercent =
    batchTotalCount > 0 ? Math.min(100, Math.round((batchDoneCount / batchTotalCount) * 100)) : 0;

  // Accurate pixel-second & live-progress ETA across parallel images and sequential videos.
  const { etaMs, etaPending } = useMemo(
    () =>
      computeBatchEta({
        files,
        nowMs,
        isCompressing,
        imageConcurrency,
      }),
    [files, nowMs, isCompressing, imageConcurrency]
  );

  return (
    <div className="shell">
      <TopBar
        outputRoot={outputRoot}
        adbDevices={adbDevices}
        adbStatus={adbStatus}
        onOpenOutput={handleOpenOutputDir}
        onOpenAnalytics={() => setShowAnalytics(true)}
        onOpenHistory={handleOpenHistory}
        onOpenAdb={() => {
          refreshAdbStatus();
          setShowAdbModal(true);
        }}
      />

      <div>
        <ImportStrip
          onPathsSelected={handlePathsSelected}
          onOpenAdb={() => {
            refreshAdbStatus();
            setShowAdbModal(true);
          }}
          isInspecting={isInspecting}
          inspectProgress={inspectProgress}
          isDraggingOver={isDraggingOver}
        />

        {errorMsg && (
          <div className="inline-banner inline-banner--error" role="alert">
            <div className="inline-banner__text">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setErrorMsg('')}
              aria-label="Dismiss error"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        {noticeMsg && (
          <div className="inline-banner inline-banner--warning" role="status">
            <div className="inline-banner__text">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{noticeMsg}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setNoticeMsg('')}
              aria-label="Dismiss notice"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <main className="workspace">
        <div className="workspace__bar">
          <div className="segmented" role="tablist" aria-label="View mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'split'}
              className={`segmented__btn ${viewMode === 'split' ? 'segmented__btn--active' : ''}`}
              onClick={() => setViewMode('split')}
            >
              <span>Split</span>
              <span className="segmented__count">{files.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'image'}
              className={`segmented__btn ${viewMode === 'image' ? 'segmented__btn--active' : ''}`}
              onClick={() => setViewMode('image')}
            >
              <span>Images</span>
              <span className="segmented__count">{allImages.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'video'}
              className={`segmented__btn ${viewMode === 'video' ? 'segmented__btn--active' : ''}`}
              onClick={() => setViewMode('video')}
            >
              <span>Videos</span>
              <span className="segmented__count">{allVideos.length}</span>
            </button>
          </div>

          {files.length > 0 && (
            <div className="filter-group">
              {(modifiedCount > 0 || failedCount > 0 || statusFilter !== 'all') && (
                <div className="segmented" aria-label="Filter status">
                  <button
                    type="button"
                    className={`segmented__btn ${statusFilter === 'all' ? 'segmented__btn--active' : ''}`}
                    onClick={() => setStatusFilter('all')}
                  >
                    All
                  </button>
                  {modifiedCount > 0 && (
                    <button
                      type="button"
                      className={`segmented__btn ${statusFilter === 'modified' ? 'segmented__btn--active' : ''}`}
                      onClick={() => setStatusFilter('modified')}
                    >
                      Modified <span className="segmented__count">{modifiedCount}</span>
                    </button>
                  )}
                  {failedCount > 0 && (
                    <button
                      type="button"
                      className={`segmented__btn ${statusFilter === 'failed' ? 'segmented__btn--active' : ''}`}
                      onClick={() => setStatusFilter('failed')}
                    >
                      Failed <span className="segmented__count">{failedCount}</span>
                    </button>
                  )}
                </div>
              )}

              <input
                ref={filterInputRef}
                type="search"
                className="filter-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSearchQuery('');
                }}
                placeholder="Filter files…"
                aria-label="Filter files by name"
              />
            </div>
          )}
        </div>

        <div className={`sections-grid ${viewMode !== 'split' ? 'sections-grid--single' : ''}`}>
          {(viewMode === 'split' || viewMode === 'image') && (
            <MediaSection
              title="Images"
              mediaType="image"
              items={visibleImages}
              defaultSetting={defaultImageQ}
              sortBy={imageSort}
              onSortChange={(s) => handleSortSection('image', s)}
              onChangeSectionDefault={(v) => handleChangeSectionDefault('image', v)}
              onResetSectionDefaults={() => handleResetSectionDefaults('image')}
              onToggleDefault={handleToggleDefault}
              onChangeSetting={handleChangeSetting}
              onMove={handleMoveItem}
              onRemove={handleRemoveFile}
              onOpenExternal={handleOpenExternal}
              onRevealOutput={handleRevealOutput}
              onRecompressSingle={handleRecompressSingle}
              onMeasureSection={() => handleMeasureSection('image')}
              isMeasuring={measuringType === 'image'}
              isCompressing={isCompressing}
              nowMs={nowMs}
            />
          )}

          {(viewMode === 'split' || viewMode === 'video') && (
            <MediaSection
              title="Videos"
              mediaType="video"
              items={visibleVideos}
              defaultSetting={defaultVideoCrf}
              sortBy={videoSort}
              onSortChange={(s) => handleSortSection('video', s)}
              onChangeSectionDefault={(v) => handleChangeSectionDefault('video', v)}
              onResetSectionDefaults={() => handleResetSectionDefaults('video')}
              onToggleDefault={handleToggleDefault}
              onChangeSetting={handleChangeSetting}
              onMove={handleMoveItem}
              onRemove={handleRemoveFile}
              onOpenExternal={handleOpenExternal}
              onRevealOutput={handleRevealOutput}
              onRecompressSingle={handleRecompressSingle}
              onMeasureSection={() => handleMeasureSection('video')}
              isMeasuring={measuringType === 'video'}
              isCompressing={isCompressing}
              nowMs={nowMs}
            />
          )}
        </div>
      </main>

      <ActionDock
        totalCount={files.length}
        totalOriginal={totalOriginal}
        totalTarget={totalTarget}
        hasEstimates={hasEstimates}
        actionState={actionState}
        copyBackCount={copyBackTargets.length}
        isCompressing={isCompressing}
        isCopyingBack={isCopyingBack}
        isInspecting={isInspecting}
        showTimer={isCompressing || Boolean(jobSummary)}
        liveBatchMs={liveBatchMs}
        batchProgress={{ done: batchDoneCount, total: batchTotalCount, percent: batchPercent }}
        etaMs={etaMs}
        etaPending={etaPending}
        onClearAll={handleClearAll}
        onStop={handleStop}
        onCopyBack={() => setConfirmCopyBack(true)}
        onPrimaryAction={handlePrimaryAction}
      />

      {confirmCopyBack && (
        <div className="backdrop" onClick={() => setConfirmCopyBack(false)}>
          <div
            className="modal"
            style={{ width: 'min(440px, 100%)' }}
            role="alertdialog"
            aria-modal="true"
            aria-label="Confirm Copy Back"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal__header">
              <h3>Replace {copyBackTargets.length} original file(s)?</h3>
            </div>
            <div className="modal__body" style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)' }}>
              Compressed files will overwrite the originals (removing replaced old extensions) and the temporary output folder will be deleted once moved.
            </div>
            <div className="modal__footer">
              <button type="button" className="btn btn--ghost" onClick={() => setConfirmCopyBack(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn--primary" onClick={executeConfirmedCopyBack}>
                Copy Back &amp; Clean Up
              </button>
            </div>
          </div>
        </div>
      )}

      {showAdbModal && (
        <AdbBrowserModal
          adbStatus={adbStatus}
          devices={adbDevices}
          onRefreshStatus={refreshAdbStatus}
          onPulled={handleAdbPulled}
          onClose={() => setShowAdbModal(false)}
        />
      )}

      {copyBackOutcome && (
        <CopyBackResultModal
          outcome={copyBackOutcome}
          onClose={() => setCopyBackOutcome(null)}
          onOpenOutput={handleOpenOutputDir}
        />
      )}

      {showHistory && (
        <HistoryDrawer
          jobs={historyJobs}
          onClose={() => setShowHistory(false)}
          onOpenOutput={handleOpenOutputDir}
        />
      )}

      {showAnalytics && <AnalyticsModal onClose={() => setShowAnalytics(false)} />}

      {isDraggingOver && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay__card">
            <div className="drop-overlay__icon">
              <ArrowDownToLine size={28} />
            </div>
            <div className="drop-overlay__title">
              {isInspecting || isCompressing
                ? 'Please wait until the current task finishes'
                : 'Drop anywhere to add photos, videos, or folders'}
            </div>
            <div className="drop-overlay__sub">
              {isInspecting || isCompressing
                ? 'Files cannot be added while busy'
                : 'JPG, PNG, WebP · MP4, MOV, MKV, AVI'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
