const clients = new Map();
const pendingEvents = new Map();
const BUFFER_TTL_MS = 30_000;
const MAX_BUFFERED_EVENTS = 200;
const TERMINAL_EVENTS = new Set(['job-complete', 'inspect-complete', 'inspect-error']);

function clearPending(jobId) {
  const entry = pendingEvents.get(jobId);
  if (entry?.timer) clearTimeout(entry.timer);
  pendingEvents.delete(jobId);
}

function safeWrite(res, data) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(data);
    return true;
  } catch {
    return false;
  }
}

export function addSseClient(jobId, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  if (!clients.has(jobId)) {
    clients.set(jobId, new Set());
  }
  clients.get(jobId).add(res);

  // Flush any events emitted before EventSource finished connecting
  const buffered = pendingEvents.get(jobId);
  if (buffered?.events.length) {
    for (const chunk of buffered.events) {
      safeWrite(res, chunk);
    }
    clearPending(jobId);
  }

  res.on('close', () => {
    const set = clients.get(jobId);
    if (set) {
      set.delete(res);
      if (set.size === 0) clients.delete(jobId);
    }
  });
}

export function emitJobEvent(jobId, eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  const set = clients.get(jobId);
  if (set && set.size > 0) {
    for (const res of Array.from(set)) {
      if (!safeWrite(res, data)) {
        set.delete(res);
      }
    }
    if (set.size === 0) clients.delete(jobId);
    if (TERMINAL_EVENTS.has(eventName)) clearPending(jobId);
    return;
  }

  // Buffer briefly so ultra-fast jobs/scans never drop early or terminal events
  let entry = pendingEvents.get(jobId);
  if (!entry) {
    const timer = setTimeout(() => clearPending(jobId), BUFFER_TTL_MS);
    timer.unref?.();
    entry = { events: [], timer };
    pendingEvents.set(jobId, entry);
  }
  if (entry.events.length < MAX_BUFFERED_EVENTS || TERMINAL_EVENTS.has(eventName)) {
    entry.events.push(data);
  }
}
