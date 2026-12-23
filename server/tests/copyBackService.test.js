import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { executeCopyBack } from '../src/services/copyBackService.js';

test('executeCopyBack handles PC overwrite, extension replace (discard old), PDF untouched, MTP notice, and ADB success/failure', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-cb-'));
  const pcFolder = path.join(tmpDir, 'abc');
  const outFolder = path.join(tmpDir, 'out');
  await fs.mkdir(pcFolder, { recursive: true });
  await fs.mkdir(outFolder, { recursive: true });

  const oldPng = path.join(pcFolder, 'xyz.png');
  const pdfFile = path.join(pcFolder, 'keep.pdf');
  const compJpg = path.join(outFolder, 'xyz.jpg');
  const compMtp = path.join(outFolder, 'mtp.jpg');
  const compAdb = path.join(outFolder, 'phone.jpg');
  const compAdbFail = path.join(outFolder, 'fail.jpg');

  await fs.writeFile(oldPng, 'old-png-bytes');
  await fs.writeFile(pdfFile, 'important-pdf');
  await fs.writeFile(compJpg, 'new-jpg-bytes');
  await fs.writeFile(compMtp, 'mtp-jpg-bytes');
  await fs.writeFile(compAdb, 'adb-jpg-bytes');
  await fs.writeFile(compAdbFail, 'adb-fail-bytes');

  const removedRemote = [];
  let rescans = 0;

  try {
    const outcome = await executeCopyBack(
      [
        {
          fileId: 'pc-1',
          originalName: 'xyz.png',
          origin: 'pc',
          sourcePath: oldPng,
          outputPath: compJpg,
        },
        {
          fileId: 'mtp-1',
          originalName: 'mtp.jpg',
          origin: 'mtp-temp',
          sourcePath: compMtp,
          outputPath: compMtp,
        },
        {
          fileId: 'adb-ok',
          originalName: 'phone.png',
          origin: 'adb',
          adbSerial: 'SER1',
          remoteSourcePath: '/sdcard/abc/phone.png',
          outputPath: compAdb,
        },
        {
          fileId: 'adb-fail',
          originalName: 'fail.png',
          origin: 'adb',
          adbSerial: 'SER1',
          remoteSourcePath: '/sdcard/abc/fail.png',
          outputPath: compAdbFail,
        },
        {
          fileId: 'skip-1',
          originalName: 'uncompressed.jpg',
          origin: 'pc',
          sourcePath: oldPng,
          outputPath: '',
        },
      ],
      {
        outputRoot: outFolder,
        preserveTimestampsBatch: async () => ({ ok: true }),
        pushFileWithFallback: async (_s, _l, remoteDest) => {
          if (remoteDest.includes('fail')) return { ok: false, error: 'device disconnected' };
          return { ok: true, method: 'tar-exec-in', timestampPreserved: true };
        },
        removeRemoteFile: async (_s, rp) => {
          removedRemote.push(rp);
        },
        rescanMediaStore: async () => {
          rescans++;
          return { ok: true, method: 'scan_volume' };
        },
      }
    );

    assert.equal(outcome.summary.replaced, 2);
    assert.equal(outcome.summary.discardedOld, 2);
    assert.equal(outcome.summary.deletedOutputs, 2);
    // outFolder still has mtp.jpg and fail.jpg, so NOT deleted yet
    assert.equal(outcome.summary.outputFolderDeleted, false);
    assert.equal(outcome.summary.manualMtp, 1);
    assert.equal(outcome.summary.failed, 1);
    assert.equal(outcome.summary.skipped, 1);

    // Confirm replaced output files were removed from outFolder while uncopied files stayed
    assert.equal(await fs.access(compJpg).then(() => true).catch(() => false), false);
    assert.equal(await fs.access(compAdb).then(() => true).catch(() => false), false);
    assert.equal(await fs.access(compMtp).then(() => true).catch(() => false), true);
    assert.equal(await fs.access(compAdbFail).then(() => true).catch(() => false), true);

    // Second test: when ALL files in an output folder are copied back, the folder itself is deleted
    const cleanOut = path.join(tmpDir, 'clean-out');
    const cleanSub = path.join(cleanOut, 'Trip');
    await fs.mkdir(cleanSub, { recursive: true });
    const cleanSrc = path.join(pcFolder, 'solo.jpg');
    const cleanComp = path.join(cleanSub, 'solo.jpg');
    await fs.writeFile(cleanSrc, 'old');
    await fs.writeFile(cleanComp, 'new');
    const cleanOutcome = await executeCopyBack(
      [{ fileId: 'solo', originalName: 'solo.jpg', origin: 'pc', sourcePath: cleanSrc, outputPath: cleanComp }],
      { outputRoot: cleanOut, preserveTimestampsBatch: async () => ({ ok: true }) }
    );
    assert.equal(cleanOutcome.summary.replaced, 1);
    assert.equal(cleanOutcome.summary.outputFolderDeleted, true);
    assert.equal(await fs.access(cleanOut).then(() => true).catch(() => false), false);

    // Prefix collision guard: sibling folder sharing outputRoot prefix must NOT be touched
    const baseOut = path.join(tmpDir, 'out-pref');
    const siblingOut = path.join(tmpDir, 'out-pref2');
    await fs.mkdir(baseOut, { recursive: true });
    await fs.mkdir(siblingOut, { recursive: true });
    const prefSrc = path.join(pcFolder, 'pref.jpg');
    const prefSibling = path.join(siblingOut, 'pref.jpg');
    await fs.writeFile(prefSrc, 'old');
    await fs.writeFile(prefSibling, 'sibling');
    const prefOutcome = await executeCopyBack(
      [{ fileId: 'pref', originalName: 'pref.jpg', origin: 'pc', sourcePath: prefSrc, outputPath: prefSibling }],
      { outputRoot: baseOut, preserveTimestampsBatch: async () => ({ ok: true }) }
    );
    assert.equal(prefOutcome.summary.replaced, 1);
    // siblingOut is outside baseOut so cleanupEmptyDirs must NOT delete siblingOut
    assert.equal(await fs.access(siblingOut).then(() => true).catch(() => false), true);
    assert.equal(await fs.access(baseOut).then(() => true).catch(() => false), false);

    // PC: xyz.jpg exists, old xyz.png discarded, keep.pdf untouched
    const newJpgExists = await fs.access(path.join(pcFolder, 'xyz.jpg')).then(() => true).catch(() => false);
    const oldPngExists = await fs.access(oldPng).then(() => true).catch(() => false);
    const pdfExists = await fs.access(pdfFile).then(() => true).catch(() => false);
    assert.equal(newJpgExists, true);
    assert.equal(oldPngExists, false);
    assert.equal(pdfExists, true);

    // ADB: only phone.png deleted (fail.png NOT deleted because push failed)
    assert.deepEqual(removedRemote, ['/sdcard/abc/phone.png']);
    assert.equal(rescans, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
