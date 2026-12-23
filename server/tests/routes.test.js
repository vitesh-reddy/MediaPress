import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { createCompressRouter } from '../src/routes/compressRoutes.js';

async function createTestServer(tmpDir) {
  const thumbnailsDir = path.join(tmpDir, 'thumbs');
  const historyFile = path.join(tmpDir, 'history.json');
  const stagingRoot = path.join(tmpDir, 'Compressor');
  const outputRoot = path.join(stagingRoot, 'Compressed Files');
  const fakeTempDir = path.join(tmpDir, 'FakeTemp');
  await Promise.all([
    fs.mkdir(thumbnailsDir, { recursive: true }),
    fs.mkdir(stagingRoot, { recursive: true }),
    fs.mkdir(outputRoot, { recursive: true }),
    fs.mkdir(fakeTempDir, { recursive: true }),
  ]);

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createCompressRouter({
      thumbnailsDir,
      historyFile,
      stagingRoot,
      outputRoot,
      tempDir: fakeTempDir,
      copyBackDeps: { preserveTimestampsBatch: async () => ({ ok: true }) },
    })
  );

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, stagingRoot, outputRoot, fakeTempDir });
    });
  });
}

test('API routes: temp staging copy, 96px thumbnails, compress to Compressor\\Compressed Files, Copy Back discards old .png', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-routes2-'));
  const { server, baseUrl, stagingRoot, outputRoot, fakeTempDir } = await createTestServer(tmpDir);

  const pcDir = path.join(tmpDir, 'Trip2026');
  const subDir = path.join(pcDir, 'Day1');
  const mtpDir = path.join(fakeTempDir, 'PhoneDCIM');
  await Promise.all([
    fs.mkdir(subDir, { recursive: true }),
    fs.mkdir(mtpDir, { recursive: true }),
  ]);

  const pcPng = path.join(subDir, 'photo.png');
  const pdfFile = path.join(subDir, 'itinerary.pdf');
  const mtpJpg = path.join(mtpDir, 'shot.jpg');
  const zeroImg = path.join(subDir, 'empty.jpg');
  const badImg = path.join(subDir, 'corrupt.jpg');

  // Generate realistic high-entropy photo buffers so PNG/high-Q JPEG compress heavily
  const w = 240;
  const h = 180;
  const noise = crypto.randomBytes(w * h * 3);

  await sharp(noise, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toFile(pcPng);
  await sharp(noise, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 98 })
    .toFile(mtpJpg);

  // Tiny solid image to verify Never-Grow Guard keeps original
  const tinyOpt = path.join(subDir, 'already-tiny.jpg');
  await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 10, b: 10 } },
  })
    .jpeg({ quality: 60 })
    .toFile(tinyOpt);
  await fs.writeFile(pdfFile, 'pdf-content');
  await fs.writeFile(zeroImg, '');
  await fs.writeFile(badImg, 'not-an-image');

  try {
    // Health exposes stagingRoot, outputRoot & live imageConcurrency
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.stagingRoot, stagingRoot);
    assert.equal(health.outputRoot, outputRoot);
    assert.ok(health.imageConcurrency >= 2);

    // Inspect PC folder + MTP Temp folder
    const inspectRes = await fetch(`${baseUrl}/api/inspect-paths`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [pcDir, mtpDir] }),
    });
    assert.equal(inspectRes.status, 200);
    const inspected = await inspectRes.json();
    assert.equal(inspected.files.length, 3);
    assert.equal(inspected.stagedCount, 1);

    const pcItem = inspected.files.find((f) => f.originalName === 'photo.png');
    const mtpItem = inspected.files.find((f) => f.originalName === 'shot.jpg');
    const tinyItem = inspected.files.find((f) => f.originalName === 'already-tiny.jpg');

    assert.equal(pcItem.origin, 'pc');
    assert.ok(pcItem.thumbUrl.startsWith('/thumbnails/'));
    assert.equal(mtpItem.origin, 'mtp-temp');
    assert.ok(mtpItem.sourcePath.startsWith(stagingRoot));

    // Confirm corrupt/empty skipped & PDF ignored
    assert.equal(inspected.skipped.length, 2);

    // POST /api/estimate handles valid image & NaN setting fallback cleanly
    const estRes = await fetch(`${baseUrl}/api/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [
          { fileId: pcItem.fileId, settingValue: 75 },
          { fileId: mtpItem.fileId, settingValue: 'not-a-number' },
        ],
      }),
    });
    assert.equal(estRes.status, 200);
    const estData = await estRes.json();
    assert.equal(estData.results.length, 2);
    assert.equal(estData.results.every((r) => r.expectedBytes > 0 && r.measured === true), true);

    // Compress all three
    const compRes = await fetch(`${baseUrl}/api/compress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [
          { fileId: pcItem.fileId, settingValue: 75 },
          { fileId: mtpItem.fileId, settingValue: 75 },
          { fileId: tinyItem.fileId, settingValue: 90 },
        ],
      }),
    });
    assert.equal(compRes.status, 200);

    const expectedPcOut = path.join(outputRoot, 'Trip2026', 'Day1', 'photo.jpg');
    const expectedMtpOut = path.join(outputRoot, 'PhoneDCIM', 'shot.jpg');
    const expectedTinyOut = path.join(outputRoot, 'Trip2026', 'Day1', 'already-tiny.jpg');
    let lastJob = null;
    for (let i = 0; i < 60; i++) {
      const hist = await (await fetch(`${baseUrl}/api/history`)).json();
      if (hist.jobs?.[0]?.status === 'completed') {
        lastJob = hist.jobs[0];
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(lastJob);
    const pcJobFile = lastJob.files.find((f) => f.fileId === pcItem.fileId);
    const mtpJobFile = lastJob.files.find((f) => f.fileId === mtpItem.fileId);
    assert.equal(pcJobFile.status, 'completed', `pc failed: ${JSON.stringify(pcJobFile)}`);
    assert.equal(mtpJobFile.status, 'completed', `mtp failed: ${JSON.stringify(mtpJobFile)}`);
    assert.equal(await fs.access(expectedPcOut).then(() => true).catch(() => false), true, `pc out missing: ${JSON.stringify(pcJobFile)}`);
    assert.equal(await fs.access(expectedMtpOut).then(() => true).catch(() => false), true, `mtp out missing: ${JSON.stringify(mtpJobFile)}`);
    // Never-Grow Guard removes bloated output and flags keptOriginal=true
    assert.equal(await fs.access(expectedTinyOut).then(() => true).catch(() => false), false);
    assert.equal(lastJob.files.find((f) => f.fileId === tinyItem.fileId).keptOriginal, true);

    // Copy Back both: PC replaces photo.png -> photo.jpg (discards photo.png), MTP reports manual-mtp
    const cbRes = await fetch(`${baseUrl}/api/copy-back`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: [pcItem.fileId, mtpItem.fileId] }),
    });
    assert.equal(cbRes.status, 200);
    const cbData = await cbRes.json();
    assert.equal(cbData.summary.replaced, 1);
    assert.equal(cbData.summary.discardedOld, 1);
    assert.equal(cbData.summary.manualMtp, 1);

    assert.equal(await fs.access(path.join(subDir, 'photo.jpg')).then(() => true).catch(() => false), true);
    assert.equal(await fs.access(pcPng).then(() => true).catch(() => false), false);
    assert.equal(await fs.access(pdfFile).then(() => true).catch(() => false), true);

    // Simulate a new session re-adding the replaced photo.jpg -> matches exact history entry (Q 75)
    await fetch(`${baseUrl}/api/staged/${pcItem.fileId}`, { method: 'DELETE' });
    const reInspectRes = await fetch(`${baseUrl}/api/inspect-paths`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [path.join(subDir, 'photo.jpg')] }),
    });
    const reInspected = await reInspectRes.json();
    assert.equal(reInspected.files[0].metadata.alreadyCompressed, true);
    assert.equal(reInspected.files[0].metadata.previousSetting, 75);

    // POST /api/estimate short-circuits Q >= previousSetting (75 and 85 both return originalBytes)
    const skipEstRes = await fetch(`${baseUrl}/api/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [{ fileId: reInspected.files[0].fileId, settingValue: 85 }],
      }),
    });
    const skipEstData = await skipEstRes.json();
    assert.equal(skipEstData.results[0].expectedBytes, reInspected.files[0].originalBytes);

    // GET /api/analytics returns accurate stats strictly from completed files
    const analyticsRes = await fetch(`${baseUrl}/api/analytics?mode=unique`);
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.equal(analytics.totals.count, 3);
    assert.equal(analytics.totals.keptOriginal, 1);
    assert.ok(analytics.totals.savedBytes > 0);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
