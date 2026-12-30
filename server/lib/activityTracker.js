// Tracks which agents are currently streaming and live delegated worker jobs,
// notifying WebSocket and SSE listeners in real time.

const active = new Map();       // concurrent DMs, room turns and assignments per agent
const chats = new Map();        // active resumable direct chat sessions
const activeRooms = new Set();  // active resumable group chat rooms
const jobs = new Map();         // jobId -> live worker job metadata
const listeners = new Set();    // SSE response objects
const sockets = new Set();

function snapshot() {
  return {
    type: 'activity_snapshot',
    active: getActive(),
    jobs: getActiveJobs(),
    chats: Object.fromEntries(chats),
    rooms: [...activeRooms],
  };
}

function subscribeSocket(ws) {
  sockets.add(ws);
  ws.once('close', () => sockets.delete(ws));
  ws.on('error', () => ws.terminate());
  ws.send(JSON.stringify(snapshot()));
}

function broadcast(event) {
  const json = JSON.stringify(event);
  for (const ws of sockets) {
    if (ws.readyState !== ws.OPEN) continue;
    // Slow viewers can recover from a fresh snapshot instead of buffering forever.
    if (ws.bufferedAmount > 1024 * 1024) ws.terminate();
    else ws.send(json);
  }
  const data = `data: ${json}\n\n`;
  for (const res of listeners) {
    try { res.write(data); } catch {} /* SSE client may have disconnected */
  }
}

function setActive(agentId, sessionId = null) {
  const count = active.get(agentId) || 0;
  active.set(agentId, count + 1);
  if (sessionId) chats.set(agentId, sessionId);
  if (!count || sessionId) broadcast({ agentId, status: 'streaming', chatSessionId: sessionId });
}

function setIdle(agentId, sessionId = null) {
  const count = active.get(agentId);
  if (!count) return;
  if (sessionId) chats.delete(agentId);
  if (count > 1) {
    active.set(agentId, count - 1);
    if (sessionId) broadcast({ agentId, status: 'streaming', chatSessionId: null });
    return;
  }
  active.delete(agentId);
  broadcast({ agentId, status: 'idle' });
}

function getActive() {
  return [...active.keys()];
}

function setRoomActive(roomId) {
  if (!roomId) return;
  const key = String(roomId);
  if (activeRooms.has(key)) return;
  activeRooms.add(key);
  broadcast({ type: 'room_activity', roomId: key, status: 'streaming' });
}

function setRoomIdle(roomId) {
  if (!roomId) return;
  const key = String(roomId);
  if (!activeRooms.delete(key)) return;
  broadcast({ type: 'room_activity', roomId: key, status: 'idle' });
}

function getActiveRooms() {
  return [...activeRooms];
}

function startJob(job) {
  if (!job?.jobId) return null;
  const entry = {
    jobId: String(job.jobId),
    agentId: job.agentId || null,
    name: job.name || 'Worker',
    role: job.role || '',
    avatarColor: job.avatarColor || '#d97706',
    model: job.model || '',
    task: String(job.task || '').slice(0, 240),
    temporary: Boolean(job.temporary),
    parentId: job.parentId || null,
    phase: job.phase || 'starting',
    currentTool: job.currentTool || null,
    startedAt: job.startedAt || Date.now(),
  };
  jobs.set(entry.jobId, entry);
  broadcast({ type: 'job_start', job: entry });
  return entry;
}

function updateJob(jobId, patch = {}) {
  if (!jobId) return null;
  const existing = jobs.get(String(jobId));
  if (!existing) return null;
  const updated = { ...existing, ...patch };
  if (
    updated.phase === existing.phase
    && updated.currentTool === existing.currentTool
    && updated.task === existing.task
  ) {
    return existing;
  }
  jobs.set(existing.jobId, updated);
  broadcast({ type: 'job_update', job: updated });
  return updated;
}

function endJob(jobId) {
  if (!jobId) return;
  const key = String(jobId);
  if (!jobs.has(key)) return;
  jobs.delete(key);
  broadcast({ type: 'job_end', jobId: key });
}

function getActiveJobs() {
  return [...jobs.values()];
}

function addListener(res) {
  listeners.add(res);
}

function removeListener(res) {
  listeners.delete(res);
}

function closeListeners() {
  for (const ws of sockets) ws.terminate();
  sockets.clear();
  for (const res of listeners) {
    // Headers already advertised keep-alive. Close the socket after flushing
    // the final chunk so it cannot outlive the server's idle connection sweep.
    const socket = res.socket;
    try { res.end(() => socket?.end()); } catch { /* already disconnected */ }
  }
  listeners.clear();
}

module.exports = {
  snapshot,
  subscribeSocket,
  sessionSaved: (agentId, sessionId) => broadcast({ type: 'session_saved', agentId, sessionId }),
  agentsChanged: (agentId = null) => broadcast({ type: 'agents_changed', ...(agentId ? { agentId } : {}) }),
  roomsChanged: (roomId = null) => broadcast({ type: 'rooms_changed', ...(roomId ? { roomId } : {}) }),
  getActiveChats: () => Object.fromEntries(chats),
  getActiveRooms,
  setRoomActive,
  setRoomIdle,
  setActive,
  setIdle,
  getActive,
  startJob,
  updateJob,
  endJob,
  getActiveJobs,
  addListener,
  removeListener,
  closeListeners,
};
