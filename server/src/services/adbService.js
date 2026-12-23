import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isMediaExtension, posixQuote } from '../utils/formatters.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TAR_BIN =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

function resolveAdbBin(deps = {}) {
  return deps.adbBin || process.env.ADB_BIN || 'adb';
}

function resolveTarBin(deps = {}) {
  return deps.tarBin || process.env.TAR_BIN || DEFAULT_TAR_BIN;
}

async function defaultExec(bin, args, opts = {}) {
  return execFileAsync(bin, args, {
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    timeout: opts.timeout || 120_000,
    ...opts,
  });
}

/**
 * Parse `adb version` output (e.g. "Android Debug Bridge version 1.0.32" or "1.0.41").
 */
export function parseAdbVersion(stdout = '') {
  const match = String(stdout).match(/version\s+(\d+)\.(\d+)\.(\d+)/i);
  if (!match) {
    return { version: 'unknown', major: 0, minor: 0, patch: 0, isOutdated: false };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const isOutdated = major === 1 && minor === 0 && patch < 41;
  return { version: `${major}.${minor}.${patch}`, major, minor, patch, isOutdated };
}

/**
 * Parse `adb devices -l` output into structured device entries.
 */
export function parseAdbDevices(stdout = '') {
  const lines = String(stdout).split(/\r?\n/);
  const devices = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const modelMatch = line.match(/model:([^\s]+)/);
    const productMatch = line.match(/product:([^\s]+)/);
    devices.push({
      serial,
      state,
      model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : serial,
      product: productMatch ? productMatch[1] : '',
    });
  }

  return devices;
}

/**
 * Parse Android toybox `ls -la` output into directories & supported media files.
 * Excludes non-media files (PDFs, docs, etc.), `.`, `..`, and `._*`.
 */
export function parseLsOutput(stdout = '', currentDir = '/sdcard') {
  const baseDir = currentDir.endsWith('/') && currentDir.length > 1 ? currentDir.slice(0, -1) : currentDir;
  const entries = [];

  for (const raw of String(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('total ')) continue;

    // Typical toybox/gnu ls -la:
    // drwxrwx--x 4 root sdcard_rw 4096 2026-09-17 20:32 Camera
    // -rw-rw---- 1 root sdcard_rw 3451234 2026-09-17 20:32 IMG_001.jpg
    const match = line.match(/^([dlrwxstST-]{10})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/);
    if (!match) continue;

    const perms = match[1];
    const size = Number(match[2] || 0);
    const dateStr = match[3];
    let name = match[4];

    const isDir = perms.startsWith('d');
    const isLink = perms.startsWith('l');
    if (isLink) {
      const arrowIdx = name.indexOf(' -> ');
      if (arrowIdx !== -1) name = name.slice(0, arrowIdx);
    }

    if (!name || name === '.' || name === '..' || name.startsWith('._')) continue;

    const remotePath = baseDir === '/' ? `/${name}` : `${baseDir}/${name}`;
    if (isDir) {
      entries.push({ name, path: remotePath, isDir: true, size: 0, date: dateStr, isMedia: false });
    } else {
      const ext = path.posix.extname(name);
      if (isMediaExtension(ext) && size > 0) {
        entries.push({ name, path: remotePath, isDir: false, size, date: dateStr, isMedia: true });
      }
    }
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return entries;
}

export async function detectAdb(deps = {}) {
  const exec = deps.exec || defaultExec;
  const adbBin = resolveAdbBin(deps);
  const tarBin = resolveTarBin(deps);
  const hasTar = await fs.access(tarBin).then(() => true).catch(() => false);

  try {
    const { stdout } = await exec(adbBin, ['version'], { timeout: 10_000 });
    const parsed = parseAdbVersion(stdout);
    return {
      available: true,
      ...parsed,
      hasTar,
      warning: parsed.isOutdated
        ? `Your installed adb is v${parsed.version} (legacy). Update to Android SDK Platform-Tools (v1.0.41+) for reliable Android 13–15 transfers and timestamp preservation.`
        : '',
    };
  } catch (err) {
    return {
      available: false,
      version: '',
      isOutdated: false,
      hasTar,
      error: err.message || 'adb not found on PATH',
      warning: 'ADB was not found. Install Android SDK Platform-Tools to browse and copy back to Android phones.',
    };
  }
}

export async function listDevices(deps = {}) {
  const exec = deps.exec || defaultExec;
  const { stdout } = await exec(resolveAdbBin(deps), ['devices', '-l'], { timeout: 10_000 });
  return parseAdbDevices(stdout);
}

export async function listDirectory(serial, remotePath = '/sdcard', deps = {}) {
  const exec = deps.exec || defaultExec;
  const cleanPath = remotePath && remotePath.startsWith('/') ? remotePath : '/sdcard';
  // Trailing slash dereferences Android symlinks such as /sdcard.
  const targetPath = cleanPath.endsWith('/') ? cleanPath : `${cleanPath}/`;
  const { stdout } = await exec(resolveAdbBin(deps), ['-s', serial, 'shell', `ls -l ${posixQuote(targetPath)}`], {
    timeout: 20_000,
  });
  return parseLsOutput(stdout, cleanPath);
}

/**
 * Recursively collect all media files inside a remote Android directory or single path.
 */
async function collectPulledFiles(localTarget, remoteOrigin, stagingRoot, out = []) {
  const stat = await fs.stat(localTarget);
  if (stat.isFile()) {
    const ext = path.extname(localTarget);
    const base = path.basename(localTarget);
    if (isMediaExtension(ext) && !base.startsWith('._') && stat.size > 0) {
      out.push({
        fullPath: localTarget,
        relativePath: path.relative(stagingRoot, localTarget),
        remoteSourcePath: remoteOrigin,
      });
    }
    return out;
  }

  if (stat.isDirectory()) {
    const entries = await fs.readdir(localTarget, { withFileTypes: true });
    for (const entry of entries) {
      const childLocal = path.join(localTarget, entry.name);
      const childRemote = path.posix.join(remoteOrigin, entry.name);
      await collectPulledFiles(childLocal, childRemote, stagingRoot, out);
    }
  }
  return out;
}

// Pull into a fresh temp folder first so adb pull never nests Folder/Folder when staging already exists.
export async function pullRemotePaths(serial, remotePaths, stagingRoot, deps = {}) {
  const exec = deps.exec || defaultExec;
  const adbBin = resolveAdbBin(deps);
  const reservedName = String(deps.reservedOutputName || 'Compressed Files').toLowerCase();
  await fs.mkdir(stagingRoot, { recursive: true });

  const pulled = [];
  const errors = [];

  for (const remotePath of remotePaths) {
    if (!remotePath || typeof remotePath !== 'string') continue;
    const trimmed = remotePath.trim().replace(/\/+$/, '');
    const baseName = path.posix.basename(trimmed);
    if (!baseName) continue;
    if (baseName.toLowerCase() === reservedName) {
      errors.push({ remotePath: trimmed, error: `Skipped reserved folder name "${baseName}"` });
      continue;
    }

    const localDest = path.join(stagingRoot, baseName);
    const tmpRoot = await fs.mkdtemp(path.join(stagingRoot, '.mp-pull-'));
    const tmpPullDest = path.join(tmpRoot, baseName);
    try {
      await exec(adbBin, ['-s', serial, 'pull', '-a', trimmed, tmpPullDest], { timeout: 600_000 });
      await fs.rm(localDest, { recursive: true, force: true });
      await fs.rename(tmpPullDest, localDest);
      const files = await collectPulledFiles(localDest, trimmed, stagingRoot);
      pulled.push(...files);
    } catch (err) {
      errors.push({ remotePath: trimmed, error: err.message || 'adb pull failed' });
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { files: pulled, errors };
}

export async function getRemoteFileSize(serial, remotePath, deps = {}) {
  const exec = deps.exec || defaultExec;
  try {
    const { stdout } = await exec(resolveAdbBin(deps), ['-s', serial, 'shell', `stat -c %s ${posixQuote(remotePath)}`], {
      timeout: 10_000,
    });
    const parsed = Number(String(stdout).trim());
    return Number.isFinite(parsed) ? parsed : -1;
  } catch {
    return -1;
  }
}

// Raw tar over exec-in preserves Android mtime; falls back to adb push if unsupported or size mismatches.
export async function pushFileWithFallback(serial, localPath, remoteDestPath, deps = {}) {
  const exec = deps.exec || defaultExec;
  const spawnFn = deps.spawn || spawn;
  const adbBin = resolveAdbBin(deps);
  const tarBin = resolveTarBin(deps);
  const localStats = await fs.stat(localPath);
  const expectedSize = localStats.size;

  const localDir = path.dirname(localPath);
  const localBase = path.basename(localPath);
  const remoteDir = path.posix.dirname(remoteDestPath);
  const remoteBase = path.posix.basename(remoteDestPath);

  const hasTar = deps.hasTar !== undefined
    ? deps.hasTar
    : await fs.access(tarBin).then(() => true).catch(() => false);

  if (hasTar && localBase === remoteBase && !deps.skipTar) {
    const tarOk = await new Promise((resolve) => {
      try {
        const tarProc = spawnFn(tarBin, ['-cf', '-', '-C', localDir, localBase], { windowsHide: true });
        const adbProc = spawnFn(
          adbBin,
          ['-s', serial, 'exec-in', `tar -xf - -C ${posixQuote(remoteDir)} 2>/dev/null`],
          { windowsHide: true }
        );

        let done = false;
        const finish = (val) => {
          if (done) return;
          done = true;
          try {
            if (!val && tarProc.exitCode === null) tarProc.kill?.();
          } catch {
            // ignore
          }
          resolve(val);
        };

        tarProc.on('error', () => finish(false));
        adbProc.on('error', () => finish(false));
        tarProc.stdout?.on('error', () => finish(false));
        adbProc.stdin?.on('error', () => finish(false));
        adbProc.stdout?.resume();
        adbProc.stderr?.resume();
        tarProc.stderr?.resume();

        tarProc.stdout.pipe(adbProc.stdin);
        adbProc.on('close', (code) => finish(code === 0));
      } catch {
        resolve(false);
      }
    });

    if (tarOk) {
      const remoteSize = await getRemoteFileSize(serial, remoteDestPath, { exec });
      if (remoteSize === expectedSize) {
        return {
          ok: true,
          method: 'tar-exec-in',
          timestampPreserved: true,
          remoteSize,
        };
      }
    }
  }

  try {
    await exec(adbBin, ['-s', serial, 'push', localPath, remoteDestPath], { timeout: 300_000 });
    const remoteSize = await getRemoteFileSize(serial, remoteDestPath, { exec, adbBin });
    if (remoteSize === expectedSize || remoteSize === -1) {
      return {
        ok: true,
        method: 'adb-push',
        timestampPreserved: false,
        remoteSize: remoteSize === -1 ? expectedSize : remoteSize,
      };
    }
    return {
      ok: false,
      method: 'adb-push',
      timestampPreserved: false,
      error: `Remote size mismatch after push (expected ${expectedSize}, got ${remoteSize})`,
    };
  } catch (err) {
    return {
      ok: false,
      method: 'adb-push',
      timestampPreserved: false,
      error: err.message || 'adb push failed',
    };
  }
}

export async function removeRemoteFile(serial, remotePath, deps = {}) {
  const exec = deps.exec || defaultExec;
  await exec(resolveAdbBin(deps), ['-s', serial, 'shell', `rm -f ${posixQuote(remotePath)}`], { timeout: 15_000 });
}

export async function rescanMediaStore(serial, remotePaths = [], deps = {}) {
  const exec = deps.exec || defaultExec;
  const adbBin = resolveAdbBin(deps);
  try {
    await exec(
      adbBin,
      ['-s', serial, 'shell', 'content call --uri content://media --method scan_volume --arg external_primary'],
      { timeout: 60_000 }
    );
    return { ok: true, method: 'scan_volume' };
  } catch {
    for (const remotePath of remotePaths.slice(0, 50)) {
      await exec(
        adbBin,
        ['-s', serial, 'shell', `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${posixQuote(`file://${remotePath}`)}`],
        { timeout: 10_000 }
      ).catch(() => {});
    }
    return { ok: true, method: 'broadcast-fallback' };
  }
}
