import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { addSseClient, emitJobEvent } from '../src/services/sseManager.js';

function createMockRes() {
  const res = new EventEmitter();
  res.chunks = [];
  res.headers = {};
  res.writableEnded = false;
  res.destroyed = false;
  res.setHeader = (k, v) => {
    res.headers[k] = v;
  };
  res.flushHeaders = () => {};
  res.write = (data) => {
    res.chunks.push(data);
  };
  return res;
}

test('sseManager buffers early events until client connects and ignores closed sockets', () => {
  const jobId = 'early-job-1';
  emitJobEvent(jobId, 'inspect-start', { total: 2 });
  emitJobEvent(jobId, 'inspect-complete', { total: 2 });

  const res = createMockRes();
  addSseClient(jobId, res);

  assert.equal(res.chunks.length, 2);
  assert.ok(res.chunks[0].includes('event: inspect-start'));
  assert.ok(res.chunks[1].includes('event: inspect-complete'));

  // Closed/broken socket does not throw
  const broken = createMockRes();
  broken.write = () => {
    throw new Error('EPIPE');
  };
  addSseClient('broken-job', broken);
  assert.doesNotThrow(() => emitJobEvent('broken-job', 'file-progress', { percent: 50 }));
});
