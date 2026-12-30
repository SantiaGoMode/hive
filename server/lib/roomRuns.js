// Persistent in-memory registry of active Group Chat Room runs.
// Mirrors chatRuns.js: decouples multi-coworker room turns from any single
// WebSocket connection so switching tabs or navigating away never aborts
// thinking/streaming coworkers, and returning seamlessly re-attaches.

const activity = require('./activityTracker');

const RECENT_TTL_MS = 5 * 60 * 1000;

const activeRuns = new Map();     // roomId -> RoomRun
const lastCompleted = new Map();  // roomId -> { finishedAt }

function sendSafe(ws, payload) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  } catch { /* socket closed concurrently */ }
}

function createRoomRun({ roomId }) {
  const subscribers = new Set();
  const state = {
    roomId,
    startedAt: Date.now(),
    activeSpeaker: null,
    priorText: '',
    currentText: '',
    streamingThinking: '',
    thinkingDurationMs: null,
    liveTools: [],
    completedMessages: [],
  };

  function applyFrame(data) {
    if (!data || typeof data !== 'object') return;

    if (data.type === 'room_user_message' && data.message) {
      state.completedMessages.push(data.message);
      return;
    }

    if (data.type === 'room_turn_start') {
      state.priorText = '';
      state.currentText = '';
      state.streamingThinking = '';
      state.thinkingDurationMs = null;
      state.liveTools = [];
      state.startedAt = Date.now();
      state.activeSpeaker = {
        agentId: data.agentId,
        agentName: data.agentName,
        agentRole: data.agentRole || '',
        agentColor: data.agentColor || '#d97706',
        model: data.model || '',
        turnIndex: data.turnIndex ?? 0,
        totalTurns: data.totalTurns ?? 1,
        upcomingNames: Array.isArray(data.upcomingNames) ? data.upcomingNames : [],
        handoffFrom: data.handoffFrom || null,
      };
      return;
    }

    if (data.type === 'chunk') {
      if (data.kind === 'thinking') {
        state.streamingThinking += data.content || '';
        return;
      }
      if (state.thinkingDurationMs == null) {
        state.thinkingDurationMs = Date.now() - state.startedAt;
      }
      state.currentText += data.content || '';
      return;
    }

    if (data.type === 'done_partial') {
      if (state.currentText) {
        state.priorText = state.priorText
          ? `${state.priorText}\n\n${state.currentText}`
          : state.currentText;
      }
      state.currentText = '';
      return;
    }

    if (data.type === 'tool_call') {
      state.liveTools.push({
        id: data.id ?? null,
        name: data.name,
        args: data.args,
        result: null,
        status: 'pending',
        serverName: data.serverName ?? null,
      });
      return;
    }

    if (data.type === 'tool_result') {
      let matched = false;
      state.liveTools = state.liveTools.map(t => {
        if (matched || t.status !== 'pending') return t;
        const ok = data.id != null ? t.id === data.id : t.name === data.name;
        if (!ok) return t;
        matched = true;
        return { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' };
      });
      return;
    }

    if (data.type === 'room_turn_done') {
      if (data.message) {
        const finalThinkingMs = data.message.thinking
          ? (state.thinkingDurationMs ?? (Date.now() - state.startedAt))
          : null;
        const enriched = finalThinkingMs
          ? { ...data.message, thinkingDurationMs: finalThinkingMs }
          : data.message;
        state.completedMessages.push(enriched);
      }
      state.activeSpeaker = null;
      state.priorText = '';
      state.currentText = '';
      state.streamingThinking = '';
      state.thinkingDurationMs = null;
      state.liveTools = [];
      return;
    }

    if (data.type === 'room_done' || data.type === 'stopped' || data.type === 'error') {
      state.activeSpeaker = null;
      state.priorText = '';
      state.currentText = '';
      state.streamingThinking = '';
      state.thinkingDurationMs = null;
      state.liveTools = [];
      lastCompleted.set(roomId, { finishedAt: Date.now() });
    }
  }

  const channel = {
    OPEN: 1,
    readyState: 1,
    _abortCtrl: null,
    send(raw) {
      let data = null;
      try { data = JSON.parse(raw); } catch { /* forward raw anyway */ }
      if (data) applyFrame(data);
      for (const ws of [...subscribers]) {
        if (ws.readyState === ws.OPEN) {
          sendSafe(ws, raw);
        } else {
          subscribers.delete(ws);
        }
      }
    },
  };

  function getSnapshot() {
    const streamingText = state.priorText
      ? (state.currentText ? `${state.priorText}\n\n${state.currentText}` : state.priorText)
      : state.currentText;
    return {
      type: 'room_snapshot',
      roomId: state.roomId,
      startedAt: state.startedAt,
      activeSpeaker: state.activeSpeaker,
      priorText: state.priorText,
      currentText: state.currentText,
      streamingText,
      streamingThinking: state.streamingThinking,
      thinkingDurationMs: state.thinkingDurationMs,
      liveTools: state.liveTools,
      completedMessages: state.completedMessages,
    };
  }

  return {
    roomId,
    channel,
    subscribers,
    getSnapshot,
    subscribe(ws, { sendSnapshot = false } = {}) {
      if (!ws) return;
      subscribers.add(ws);
      if (sendSnapshot) sendSafe(ws, getSnapshot());
    },
    unsubscribe(ws) {
      subscribers.delete(ws);
    },
    stop() {
      if (channel._abortCtrl) {
        channel._abortCtrl.abort();
        channel._abortCtrl = null;
        return true;
      }
      return false;
    },
  };
}

function hasActiveRun(roomId) {
  return activeRuns.has(roomId);
}

function getActiveRun(roomId) {
  return activeRuns.get(roomId) || null;
}

function startRun({ roomId, ws, execute }) {
  const run = createRoomRun({ roomId });
  if (ws) run.subscribe(ws, { sendSnapshot: false });
  activeRuns.set(roomId, run);
  activity.setRoomActive(roomId);
  const promise = Promise.resolve()
    .then(() => execute(run.channel))
    .finally(() => {
      if (activeRuns.get(roomId) === run) {
        activeRuns.delete(roomId);
      }
      lastCompleted.set(roomId, { finishedAt: Date.now() });
      activity.setRoomIdle(roomId);
      run.subscribers.clear();
    });
  run.promise = promise;
  return run;
}

function attachSubscriber(roomId, ws) {
  const run = activeRuns.get(roomId);
  if (run) {
    run.subscribe(ws, { sendSnapshot: true });
    return true;
  }

  const recent = lastCompleted.get(roomId);
  if (recent && Date.now() - recent.finishedAt > RECENT_TTL_MS) {
    lastCompleted.delete(roomId);
  }
  const validRecent = lastCompleted.get(roomId);
  sendSafe(ws, {
    type: 'room_idle',
    roomId,
    recentlyFinished: Boolean(validRecent),
  });
  return false;
}

function detachSubscriber(roomId, ws) {
  const run = activeRuns.get(roomId);
  if (run) run.unsubscribe(ws);
}

function stopRun(roomId) {
  const run = activeRuns.get(roomId);
  return run ? run.stop() : false;
}

module.exports = {
  hasActiveRun,
  getActiveRun,
  startRun,
  attachSubscriber,
  detachSubscriber,
  stopRun,
};
