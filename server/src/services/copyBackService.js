import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { preserveTimestampsBatch } from './timestampService.js';
import {
  pushFileWithFallback,
  removeRemoteFile,
  rescanMediaStore,
} from './adbService.js';

/**
 * Remove empty directories from `startDir` upward, stopping at (and optionally removing) `stopRoot`.
 */
async function cleanupEmptyDirs(startDir, stopRoot) {
  if (!stopRoot) return false;
  const rootResolved = path.resolve(stopRoot).toLowerCase();
  let current = path.resolve(startDir);
  let removedRoot = false;

  while (true) {
    const currentLower = current.toLowerCase();
    if (currentLower !== rootResolved && !currentLower.startsWith(rootResolved + path.sep)) {
      break;
    }
    let entries;
    try {
      entries = await fs.readdir(current);
    } catch {
      break;
    }
    if (entries.length > 0) break;
    try {
      await fs.rmdir(current);
      if (current.toLowerCase() === rootResolved) {
        removedRoot = true;
        break;
      }
    } catch {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return removedRoot;
}

export async function executeCopyBack(items, deps = {}) {
  const pushFn = deps.pushFileWithFallback || pushFileWithFallback;
  const rmRemoteFn = deps.removeRemoteFile || removeRemoteFile;
  const rescanFn = deps.rescanMediaStore || rescanMediaStore;
  const tsBatchFn = deps.preserveTimestampsBatch || preserveTimestampsBatch;
  const outputRoot = deps.outputRoot || '';

  const results = [];
  const adbRescanMap = new Map();
  let deletedOutputs = 0;
  let outputFolderDeleted = false;

  async function removeCompressedOutputCopy(outputPath) {
    try {
      await fs.unlink(outputPath);
      deletedOutputs++;
      if (outputRoot) {
        const removedRoot = await cleanupEmptyDirs(path.dirname(outputPath), outputRoot);
        if (removedRoot) outputFolderDeleted = true;
      }
    } catch {
      // Non-fatal if already deleted
    }
  }

  for (const item of items) {
    if (!item.outputPath) {
      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: item.origin,
        status: 'skipped',
        reason: 'Not compressed yet',
      });
      continue;
    }

    let outStats;
    try {
      outStats = await fs.stat(item.outputPath);
      if (outStats.size <= 0) throw new Error('Compressed output file is empty');
    } catch (err) {
      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: item.origin,
        status: 'failed',
        reason: err.message || 'Compressed output missing',
      });
      continue;
    }

    // Case 1: MTP / Temp copy — no original phone path available
    if (item.origin === 'mtp-temp') {
      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: 'mtp-temp',
        status: 'manual-mtp',
        outputPath: item.outputPath,
        reason: 'Original phone path unavailable over MTP. Kept in Compressed Files for manual copy.',
      });
      continue;
    }

    // Case 2: Android ADB file
    if (item.origin === 'adb') {
      const serial = item.adbSerial;
      const remoteSrc = item.remoteSourcePath;
      if (!serial || !remoteSrc) {
        results.push({
          fileId: item.fileId,
          originalName: item.originalName,
          origin: 'adb',
          status: 'failed',
          reason: 'Missing device connection info',
        });
        continue;
      }

      const remoteDir = path.posix.dirname(remoteSrc);
      const outputBase = path.basename(item.outputPath);
      const remoteDest = path.posix.join(remoteDir, outputBase);

      const pushRes = await pushFn(serial, item.outputPath, remoteDest, deps.adbDeps);
      if (!pushRes.ok) {
        results.push({
          fileId: item.fileId,
          originalName: item.originalName,
          origin: 'adb',
          status: 'failed',
          reason: pushRes.error || 'Push failed',
        });
        continue;
      }

      let discardedOld = '';
      if (remoteDest !== remoteSrc) {
        try {
          await rmRemoteFn(serial, remoteSrc, deps.adbDeps);
          discardedOld = remoteSrc;
        } catch {
          // Non-fatal: new file is safely pushed
        }
      }

      if (!adbRescanMap.has(serial)) adbRescanMap.set(serial, []);
      adbRescanMap.get(serial).push(remoteDest);
      if (discardedOld) adbRescanMap.get(serial).push(discardedOld);

      await removeCompressedOutputCopy(item.outputPath);

      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: 'adb',
        status: 'replaced',
        destPath: remoteDest,
        discardedOldPath: discardedOld,
        method: pushRes.method,
        timestampPreserved: Boolean(pushRes.timestampPreserved),
      });
      continue;
    }

    // Case 3: Local PC file — safe temp copy -> timestamp restore -> rename -> discard old if ext changed
    const sourcePath = item.sourcePath;
    const targetDir = path.dirname(sourcePath);
    const outputBase = path.basename(item.outputPath);
    const destPath = path.join(targetDir, outputBase);
    const tmpDest = path.join(targetDir, `.mp-cb-${crypto.randomBytes(4).toString('hex')}-${outputBase}`);

    try {
      await fs.access(targetDir);
      await fs.copyFile(item.outputPath, tmpDest);

      const tmpStats = await fs.stat(tmpDest);
      if (tmpStats.size !== outStats.size) {
        throw new Error('Copy verification failed');
      }

      await tsBatchFn([{ srcPath: sourcePath, destPath: tmpDest }]);
      await fs.rename(tmpDest, destPath);

      const finalStats = await fs.stat(destPath);
      if (finalStats.size !== outStats.size) {
        throw new Error('Final verification failed');
      }

      let discardedOld = '';
      if (destPath.toLowerCase() !== sourcePath.toLowerCase()) {
        await fs.unlink(sourcePath).catch(() => {});
        discardedOld = sourcePath;
      }

      await removeCompressedOutputCopy(item.outputPath);

      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: 'pc',
        status: 'replaced',
        destPath,
        discardedOldPath: discardedOld,
        timestampPreserved: true,
      });
    } catch (err) {
      await fs.unlink(tmpDest).catch(() => {});
      results.push({
        fileId: item.fileId,
        originalName: item.originalName,
        origin: 'pc',
        status: 'failed',
        reason: err.message || 'Copy failed',
      });
    }
  }

  // Trigger MediaStore rescan once per connected Android device
  const rescanResults = [];
  for (const [serial, paths] of adbRescanMap.entries()) {
    const res = await rescanFn(serial, paths, deps.adbDeps);
    rescanResults.push({ serial, ...res });
  }

  // Final cleanup check on outputRoot if all files inside were emptied
  if (outputRoot && !outputFolderDeleted && results.some((r) => r.status === 'replaced')) {
    outputFolderDeleted = await cleanupEmptyDirs(outputRoot, outputRoot);
  }

  const summary = {
    replaced: results.filter((r) => r.status === 'replaced').length,
    discardedOld: results.filter((r) => Boolean(r.discardedOldPath)).length,
    deletedOutputs,
    outputFolderDeleted,
    manualMtp: results.filter((r) => r.status === 'manual-mtp').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
  };

  return { results, summary, rescanResults };
}
