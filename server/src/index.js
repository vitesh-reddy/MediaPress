import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_ROOT, getConfig } from './config.js';
import { createCompressRouter } from './routes/compressRoutes.js';

// Load server/.env regardless of process cwd (root Electron launch vs server dev).
dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

export async function startBackendServer(portOverride) {
  const cfg = getConfig();
  const listenPort = portOverride !== undefined ? portOverride : cfg.port;

  await Promise.all([
    fs.mkdir(cfg.thumbnailsDir, { recursive: true }),
    fs.mkdir(path.dirname(cfg.historyFile), { recursive: true }),
    fs.mkdir(cfg.stagingRoot, { recursive: true }),
  ]);

  const app = express();
  const corsOrigins = cfg.corsOrigin
    ? cfg.corsOrigin.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;
  app.use(cors(corsOrigins?.length ? { origin: corsOrigins } : undefined));
  app.use(express.json({ limit: '10mb' }));

  app.use('/thumbnails', express.static(cfg.thumbnailsDir, { maxAge: '7d' }));
  app.use(
    '/api',
    createCompressRouter({
      thumbnailsDir: cfg.thumbnailsDir,
      historyFile: cfg.historyFile,
      stagingRoot: cfg.stagingRoot,
      outputRoot: cfg.outputRoot,
      maxHistoryJobs: cfg.maxHistoryJobs,
      inspectConcurrency: cfg.inspectConcurrency,
      imageMaxConcurrency: cfg.imageMaxConcurrency,
      defaultImageQuality: cfg.imageDefaultQuality,
      defaultVideoCrf: cfg.videoDefaultCrf,
      adbDeps: { adbBin: cfg.adbBin, tarBin: cfg.tarBin },
      ffmpegBin: cfg.ffmpegBin,
      ffprobeBin: cfg.ffprobeBin,
    })
  );

  const hasClientDist = await fs
    .access(path.join(cfg.clientDistDir, 'index.html'))
    .then(() => true)
    .catch(() => false);

  if (hasClientDist) {
    app.use(express.static(cfg.clientDistDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(cfg.clientDistDir, 'index.html'));
    });
  }

  return new Promise((resolve) => {
    const server = app.listen(listenPort, cfg.host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      console.log(`MediaPress engine ready on http://${cfg.host}:${actualPort}`);
      resolve({
        server,
        port: actualPort,
        stagingRoot: cfg.stagingRoot,
        outputRoot: cfg.outputRoot,
      });
    });
  });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  startBackendServer();
}
