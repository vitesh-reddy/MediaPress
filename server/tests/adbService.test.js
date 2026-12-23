import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  parseAdbVersion,
  parseAdbDevices,
  parseLsOutput,
  listDirectory,
  pullRemotePaths,
  pushFileWithFallback,
  rescanMediaStore,
} from '../src/services/adbService.js';

test('parseAdbVersion flags outdated v1.0.32 and accepts v1.0.41+', () => {
  const old = parseAdbVersion('Android Debug Bridge version 1.0.32\nRevision eac51f2');
  assert.equal(old.version, '1.0.32');
  assert.equal(old.isOutdated, true);

  const modern = parseAdbVersion('Android Debug Bridge version 1.0.41\nVersion 35.0.2');
  assert.equal(modern.version, '1.0.41');
  assert.equal(modern.isOutdated, false);

  const bad = parseAdbVersion('unexpected text');
  assert.equal(bad.version, 'unknown');
});

test('parseAdbDevices parses ready, unauthorized, and offline devices', () => {
  const sample = [
    'List of devices attached',
    '* daemon started successfully',
    'ABC123    device product:cheetah model:Pixel_7_Pro device:cheetah transport_id:1',
    'XYZ789    unauthorized transport_id:2',
  ].join('\n');

  const devices = parseAdbDevices(sample);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].serial, 'ABC123');
  assert.equal(devices[0].model, 'Pixel 7 Pro');
  assert.equal(devices[1].state, 'unauthorized');
});

test('parseLsOutput keeps folders and media files while excluding PDFs, dotfiles, and ._*', () => {
  const lsOut = [
    'total 12',
    'drwxrwx--x 4 root sdcard_rw 4096 2026-09-17 20:32 .',
    'drwxrwx--x 4 root sdcard_rw 4096 2026-09-17 20:32 ..',
    'drwxrwx--x 4 root sdcard_rw 4096 2026-09-17 20:32 Vacation',
    '-rw-rw---- 1 root sdcard_rw 2500000 2026-09-17 20:32 IMG_01.jpg',
    '-rw-rw---- 1 root sdcard_rw 5000000 2026-09-17 20:32 VID_01.mp4',
    '-rw-rw---- 1 root sdcard_rw 12345 2026-09-17 20:32 notes.pdf',
    '-rw-rw---- 1 root sdcard_rw 4096 2026-09-17 20:32 ._IMG_01.jpg',
  ].join('\n');

  const entries = parseLsOutput(lsOut, '/sdcard/abc');
  assert.deepEqual(
    entries.map((e) => e.name),
    ['Vacation', 'IMG_01.jpg', 'VID_01.mp4']
  );
  assert.equal(entries[0].isDir, true);
  assert.equal(entries[1].path, '/sdcard/abc/IMG_01.jpg');
});

test('listDirectory appends trailing slash so Android /sdcard symlink lists its contents', async () => {
  const seen = [];
  const entries = await listDirectory('SER1', '/sdcard', {
    exec: async (bin, args) => {
      seen.push({ bin, args });
      return {
        stdout: 'drwxrws--- 19 u0_a0 media_rw 3452 2026-05-26 02:39 DCIM\n',
      };
    },
  });
  assert.equal(seen[0].bin, 'adb');
  assert.ok(seen[0].args[3].includes("ls -l '/sdcard/'"));
  assert.deepEqual(entries.map((e) => e.path), ['/sdcard/DCIM']);
});

test('pullRemotePaths avoids Folder/Folder nesting when staging folder already exists', async () => {
  const tmpStaging = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-pull-'));
  const existingDir = path.join(tmpStaging, 'Intern Stuff');
  await fs.mkdir(existingDir, { recursive: true });
  await fs.writeFile(path.join(existingDir, 'stale.jpg'), 'old');

  try {
    const out = await pullRemotePaths('SER1', ['/sdcard/Intern Stuff/'], tmpStaging, {
      exec: async (_bin, args) => {
        const dest = args[args.length - 1];
        await fs.mkdir(dest, { recursive: true });
        await fs.writeFile(path.join(dest, 'fresh.jpg'), 'new-bytes');
        return { stdout: '' };
      },
    });
    assert.equal(out.errors.length, 0);
    assert.deepEqual(
      out.files.map((f) => ({ rel: f.relativePath, remote: f.remoteSourcePath })),
      [{ rel: path.join('Intern Stuff', 'fresh.jpg'), remote: '/sdcard/Intern Stuff/fresh.jpg' }]
    );

    // Reserved folder name is skipped cleanly
    const reserved = await pullRemotePaths('SER1', ['/sdcard/Compressed Files'], tmpStaging, {
      exec: async () => {
        throw new Error('should not execute');
      },
    });
    assert.equal(reserved.files.length, 0);
    assert.equal(reserved.errors.length, 1);
  } finally {
    await fs.rm(tmpStaging, { recursive: true, force: true });
  }
});

test('pushFileWithFallback uses tar-exec-in when valid and falls back to adb push on error/mismatch', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-adb-'));
  const localFile = path.join(tmpDir, 'photo.jpg');
  await fs.writeFile(localFile, 'hello-world'); // 11 bytes

  try {
    // 1. Successful tar-exec-in
    const fakeSpawnOk = (bin) => {
      const ee = new EventEmitter();
      ee.stdout = new PassThrough();
      ee.stdin = new PassThrough();
      ee.stderr = new PassThrough();
      if (bin.includes('tar')) {
        setImmediate(() => ee.stdout.end('tarbytes'));
      } else {
        ee.stdin.on('finish', () => setImmediate(() => ee.emit('close', 0)));
      }
      return ee;
    };
    const resTar = await pushFileWithFallback('SER1', localFile, '/sdcard/abc/photo.jpg', {
      hasTar: true,
      spawn: fakeSpawnOk,
      exec: async () => ({ stdout: '11\n' }),
    });
    assert.equal(resTar.ok, true);
    assert.equal(resTar.method, 'tar-exec-in');
    assert.equal(resTar.timestampPreserved, true);

    // 2. Fallback to adb push when tar returns non-zero
    const fakeSpawnFail = (bin) => {
      const ee = new EventEmitter();
      ee.stdout = new PassThrough();
      ee.stdin = new PassThrough();
      ee.stderr = new PassThrough();
      if (bin.includes('tar')) {
        setImmediate(() => ee.stdout.end(''));
      } else {
        ee.stdin.on('finish', () => setImmediate(() => ee.emit('close', 1)));
      }
      return ee;
    };
    const calls = [];
    const resPush = await pushFileWithFallback('SER1', localFile, '/sdcard/abc/photo.jpg', {
      hasTar: true,
      spawn: fakeSpawnFail,
      exec: async (_bin, args) => {
        calls.push(args);
        return { stdout: '11\n' };
      },
    });
    assert.equal(resPush.ok, true);
    assert.equal(resPush.method, 'adb-push');
    assert.equal(resPush.timestampPreserved, false);
    assert.ok(calls.some((a) => a.includes('push')));

    // 3. Size mismatch after push reports failure
    const resMismatch = await pushFileWithFallback('SER1', localFile, '/sdcard/abc/photo.jpg', {
      skipTar: true,
      exec: async (_bin, args) => {
        if (args.some((a) => String(a).includes('stat'))) return { stdout: '999\n' };
        return { stdout: '' };
      },
    });
    assert.equal(resMismatch.ok, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('rescanMediaStore falls back to legacy broadcast when content call fails', async () => {
  const okRes = await rescanMediaStore('SER1', ['/sdcard/a.jpg'], {
    exec: async () => ({ stdout: '' }),
  });
  assert.equal(okRes.method, 'scan_volume');

  const broadcasts = [];
  const fbRes = await rescanMediaStore('SER1', ['/sdcard/a.jpg'], {
    exec: async (_bin, args) => {
      if (args.some((a) => String(a).includes('content call'))) throw new Error('unsupported');
      broadcasts.push(args);
      return { stdout: '' };
    },
  });
  assert.equal(fbRes.method, 'broadcast-fallback');
  assert.equal(broadcasts.length, 1);
});
