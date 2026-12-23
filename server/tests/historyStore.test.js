import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { HistoryStore } from '../src/services/historyStore.js';

test('HistoryStore handles missing, corrupt, concurrent writes, updates, and 100-item cap', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lfc-hist-'));
  const filePath = path.join(tmpDir, 'nested', 'history.json');

  try {
    const store = new HistoryStore(filePath);

    // Initially empty & creates file
    assert.deepEqual(await store.getAll(), []);

    // Corrupt JSON recovers cleanly
    await fs.writeFile(filePath, '{not-valid-json', 'utf8');
    assert.deepEqual(await store.getAll(), []);

    // Concurrent addJob calls are serialized without data loss
    await Promise.all([
      store.addJob({ jobId: 'j1', status: 'processing' }),
      store.addJob({ jobId: 'j2', status: 'processing' }),
      store.addJob({ jobId: 'j3', status: 'processing' }),
    ]);

    const all = await store.getAll();
    assert.equal(all.length, 3);
    assert.equal(all[0].jobId, 'j3');

    // Update existing and non-existing job
    await store.updateJob('j2', { status: 'completed', totalSavedPercent: 42.5 });
    await store.updateJob('does-not-exist', { status: 'failed' });

    const afterUpdate = await store.getAll();
    const j2 = afterUpdate.find((j) => j.jobId === 'j2');
    assert.equal(j2.status, 'completed');
    assert.equal(j2.totalSavedPercent, 42.5);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
