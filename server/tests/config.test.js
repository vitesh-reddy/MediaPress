import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { getConfig } from '../src/config.js';

test('getConfig reads env overrides and clamps numeric bounds safely', () => {
  const keys = [
    'STAGING_ROOT',
    'OUTPUT_ROOT',
    'HOST',
    'PORT',
    'MAX_HISTORY_JOBS',
    'IMAGE_DEFAULT_QUALITY',
    'VIDEO_DEFAULT_CRF',
    'IMAGE_MAX_CONCURRENCY',
    'ADB_BIN',
    'FFMPEG_BIN',
  ];
  const backup = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  try {
    process.env.STAGING_ROOT = path.join('tmp', 'mp-stage');
    delete process.env.OUTPUT_ROOT;
    process.env.HOST = '0.0.0.0';
    process.env.PORT = '6123';
    process.env.MAX_HISTORY_JOBS = '5000';
    process.env.IMAGE_DEFAULT_QUALITY = '120';
    process.env.VIDEO_DEFAULT_CRF = '10';
    process.env.IMAGE_MAX_CONCURRENCY = '8';
    process.env.ADB_BIN = '/custom/adb';
    process.env.FFMPEG_BIN = '/custom/ffmpeg';

    const cfg = getConfig();
    assert.equal(cfg.stagingRoot, path.resolve(path.join('tmp', 'mp-stage')));
    assert.equal(cfg.outputRoot, path.join(cfg.stagingRoot, 'Compressed Files'));
    assert.equal(cfg.host, '0.0.0.0');
    assert.equal(cfg.port, 6123);
    assert.equal(cfg.maxHistoryJobs, 1000);
    assert.equal(cfg.imageDefaultQuality, 95);
    assert.equal(cfg.videoDefaultCrf, 18);
    assert.equal(cfg.imageMaxConcurrency, 8);
    assert.equal(cfg.adbBin, '/custom/adb');
    assert.equal(cfg.ffmpegBin, '/custom/ffmpeg');
  } finally {
    for (const k of keys) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  }
});
