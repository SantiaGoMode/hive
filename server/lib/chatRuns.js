// Persistent in-memory registry of active 1-on-1 & Chief of Staff chat runs.
// Decouples turn execution from any single WebSocket connection so navigating
// to another page/coworker or switching tabs never aborts in-flight work, and
// returning to the chat seamlessly re-attaches to the live stream & team board.

const RECENT_TTL_MS = 5 * 60 * 1000;

const activeRuns = new Map();     // agentId -> ChatRun
const lastCompleted = new Map();  // agentId -> { sessionId, finishedAt }

function sendSafe(ws, payload) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  } catch { /* socket closed concurrently */ }
}

function normalizeDisplayMessages(clientMessages = []) {
  return (Array.isArray(clientMessages) ? clientMessages : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
    .map(m => ({
      role: m.role,
      content: typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.filter(p => p?.type === 'text').map(p => p.text).filter(Boolean).join('\n')
          : String(m.content || ''),
      timestamp: m.timestamp || Date.now(),
    }));
}

function createChatRun({ agentId, sessionId, model, clientMessages }) {
  const startedAt = Date.now();
  const subscribers = new Set();
  const state = {
    agentId,
    sessionId,
    model,
    startedAt,
    messages: normalizeDisplayMessages(clientMessages),
    phase: 'streaming',
    priorText: '',
    currentText: '',
    streamingThinking: '',
    thinkingDurationMs: null,
    liveTools: [],
    liveWorkers: [],
    compactedInfo: null,
    stats: null,
    sessionSaveError: null,
  };

  function upsertWorker(jobId, patch) {
    const idx = state.liveWorkers.findIndex(w => w.jobId === jobId);
    if (idx === -1) {
      state.liveWorkers.push({
        jobId,
        parentCallId: null,
        workerId: null,
        agentId: null,
        name: 'Coworker',
        role: '',
        avatarColor: '#d97706',
        model: '',
        task: '',
        temporary: false,
        created: false,
        status: 'running',
        phase: 'starting',
        currentTool: null,
        currentToolArgs: null,
        subTools: [],
        streamThinking: '',
        streamText: '',
        response: null,
        error: null,
        startedAt: Date.now(),
        finishedAt: null,
        durationMs: null,
        ...patch,
      });
    } else {
      state.liveWorkers[idx] = { ...state.liveWorkers[idx], ...patch };
    }
  }

  function applyFrame(data) {
    if (!data || typeof data !== 'object') return;

    if (data.type === 'chunk') {
      if (data.kind === 'thinking') {
        state.streamingThinking += data.content || '';
        state.phase = 'streaming';
        return;
      }
      if (state.thinkingDurationMs == null) {
        state.thinkingDurationMs = Date.now() - state.startedAt;
      }
      state.currentText += data.content || '';
      state.phase = 'streaming';
      return;
    }

    if (data.type === 'done_partial') {
      if (state.currentText) {
        state.priorText = state.priorText
          ? `${state.priorText}\n\n${state.currentText}`
          : state.currentText;
      }
      state.currentText = '';
      state.phase = 'tools';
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
      if (data.name === 'delegate_task' || data.name === 'spawn_specialist') {
        const jobId = data.id || `${data.name}-${state.liveTools.length}`;
        if (!state.liveWorkers.some(w => w.jobId === jobId)) {
          upsertWorker(jobId, {
            parentCallId: data.id ?? null,
            name: data.args?.coworker || data.args?.role || 'Coworker',
            role: data.args?.role || '',
            task: data.args?.task || '',
          });
        }
      } else if (data.name === 'run_parallel' && Array.isArray(data.args?.assignments)) {
        const parentId = data.id || `parallel-${state.liveTools.length}`;
        data.args.assignments.forEach((spec, idx) => {
          const jobId = `${parentId}:${idx}`;
          if (!state.liveWorkers.some(w => w.jobId === jobId)) {
            upsertWorker(jobId, {
              parentCallId: parentId,
              name: spec?.coworker || spec?.role || spec?.name || `Worker ${idx + 1}`,
              role: spec?.role || spec?.name || '',
              task: spec?.task || '',
            });
          }
        });
      }
      return;
    }

    if (data.type === 'worker_start') {
      if (!data.jobId) return;
      upsertWorker(data.jobId, {
        parentCallId: data.parentCallId ?? null,
        workerId: data.workerId ?? null,
        agentId: data.agentId ?? null,
        name: data.name || 'Coworker',
        role: data.role || '',
        avatarColor: data.avatarColor || '#d97706',
        model: data.model || '',
        task: data.task || '',
        temporary: false,
        created: Boolean(data.created),
        status: 'running',
        phase: 'starting',
        startedAt: data.startedAt || Date.now(),
      });
      return;
    }

    if (data.type === 'token' && data.delta) {
      let idx = data.jobId ? state.liveWorkers.findIndex(w => w.jobId === data.jobId) : -1;
      if (idx === -1 && data.subAgent) {
        const matches = state.liveWorkers.reduce(
          (acc, w, i) => (w.status === 'running' && w.name === data.subAgent ? [...acc, i] : acc),
          [],
        );
        if (matches.length === 1) idx = matches[0];
      }
      if (idx === -1) return;
      const target = state.liveWorkers[idx];
      if (data.kind === 'thinking') {
        state.liveWorkers[idx] = { ...target, streamThinking: target.streamThinking + data.delta, phase: 'thinking' };
      } else {
        state.liveWorkers[idx] = { ...target, streamText: target.streamText + data.delta, phase: 'writing' };
      }
      return;
    }

    if (data.type === 'worker_done' && data.jobId) {
      const idx = state.liveWorkers.findIndex(w => w.jobId === data.jobId);
      if (idx === -1) return;
      const w = state.liveWorkers[idx];
      const nextStatus = data.status || (data.error ? 'error' : 'done');
      state.liveWorkers[idx] = {
        ...w,
        status: nextStatus,
        phase: nextStatus,
        currentTool: null,
        currentToolArgs: null,
        durationMs: data.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
        finishedAt: Date.now(),
        ...(data.response != null ? { response: data.response } : {}),
        ...(data.error != null ? { error: data.error } : {}),
      };
      return;
    }

    if (data.type === 'sub_tool_call') {
      const wIdx = data.jobId ? state.liveWorkers.findIndex(w => w.jobId === data.jobId) : -1;
      if (wIdx >= 0) {
        const w = state.liveWorkers[wIdx];
        state.liveWorkers[wIdx] = {
          ...w,
          phase: 'tool',
          currentTool: data.name,
          currentToolArgs: data.args || null,
          subTools: [...w.subTools, { id: data.id ?? null, name: data.name, args: data.args, result: null, status: 'pending' }],
        };
        return;
      }
      state.liveTools.push({
        name: data.name,
        args: data.args,
        result: null,
        status: 'pending',
        subAgent: data.subAgent,
      });
      return;
    }

    if (data.type === 'sub_tool_result') {
      const wIdx = data.jobId ? state.liveWorkers.findIndex(w => w.jobId === data.jobId) : -1;
      if (wIdx >= 0) {
        const w = state.liveWorkers[wIdx];
        let resolvedOne = false;
        const subTools = w.subTools.map(st => {
          if (resolvedOne || st.status !== 'pending') return st;
          const match = data.id != null ? st.id === data.id : st.name === data.name;
          if (!match) return st;
          resolvedOne = true;
          return { ...st, result: data.result, status: data.result?.error ? 'error' : 'done' };
        });
        const stillPending = [...subTools].reverse().find(st => st.status === 'pending');
        state.liveWorkers[wIdx] = {
          ...w,
          subTools,
          phase: stillPending ? 'tool' : (w.status === 'running' ? 'thinking' : w.phase),
          currentTool: stillPending?.name || null,
          currentToolArgs: stillPending?.args || null,
        };
        return;
      }
      state.liveTools = state.liveTools.map(t =>
        t.name === data.name && t.status === 'pending' && t.subAgent === data.subAgent
          ? { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' }
          : t,
      );
      return;
    }

    if (data.type === 'tool_result') {
      let matched = false;
      state.liveTools = state.liveTools.map(t => {
        if (matched || t.status !== 'pending' || t.subAgent) return t;
        const isMatch = data.id != null ? t.id === data.id : t.name === data.name;
        if (!isMatch) return t;
        matched = true;
        return { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' };
      });
      if (data.name === 'delegate_task' || data.name === 'spawn_specialist') {
        state.liveWorkers = state.liveWorkers.map(w => {
          const match = data.id != null ? (w.jobId === data.id || w.parentCallId === data.id) : false;
          if (!match || w.status !== 'running') return w;
          const isErr = Boolean(data.result?.error);
          return {
            ...w,
            name: data.result?.name || w.name,
            status: isErr ? 'error' : 'done',
            phase: isErr ? 'error' : 'done',
            currentTool: null,
            currentToolArgs: null,
            durationMs: w.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
            finishedAt: Date.now(),
            ...(data.result?.response != null ? { response: data.result.response } : {}),
            ...(data.result?.error != null ? { error: data.result.error } : {}),
          };
        });
      } else if (data.name === 'run_parallel' && Array.isArray(data.result?.results)) {
        const byJob = new Map();
        data.result.results.forEach((r, idx) => {
          const key = r.jobId || (data.id ? `${data.id}:${idx}` : null);
          if (key) byJob.set(key, r);
        });
        state.liveWorkers = state.liveWorkers.map(w => {
          const r = byJob.get(w.jobId);
          if (!r || w.status !== 'running') return w;
          const isErr = Boolean(r.error) || r.status === 'error';
          return {
            ...w,
            name: r.name || w.name,
            status: isErr ? 'error' : 'done',
            phase: isErr ? 'error' : 'done',
            currentTool: null,
            currentToolArgs: null,
            durationMs: r.durationMs ?? w.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
            finishedAt: Date.now(),
            ...(r.response != null ? { response: r.response } : {}),
            ...(r.error != null ? { error: r.error } : {}),
          };
        });
      }
      return;
    }

    if (data.type === 'context_compacted') {
      state.compactedInfo = data;
      return;
    }

    if (data.type === 'stats') {
      state.stats = { tps: data.tps, output_tokens: data.output_tokens, input_tokens: data.input_tokens };
      return;
    }

    if (data.type === 'session_save_error') {
      state.sessionSaveError = data.message || 'Response generated, but Hive could not save it to chat history.';
      return;
    }

    if ((data.type === 'done' || data.type === 'stopped') && data.sessionId) {
      state.sessionId = data.sessionId;
      lastCompleted.set(agentId, { sessionId: data.sessionId, finishedAt: Date.now() });
    }
  }

  // WebSocket-shaped channel passed into runChatLoop so every frame updates
  // our snapshot and fans out to every currently subscribed viewer.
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
      type: 'run_snapshot',
      agentId: state.agentId,
      sessionId: state.sessionId,
      model: state.model,
      startedAt: state.startedAt,
      messages: state.messages,
      phase: state.phase,
      priorText: state.priorText,
      currentText: state.currentText,
      streamingText,
      streamingThinking: state.streamingThinking,
      thinkingDurationMs: state.thinkingDurationMs,
      liveTools: state.liveTools,
      liveWorkers: state.liveWorkers,
      compactedInfo: state.compactedInfo,
      stats: state.stats,
      sessionSaveError: state.sessionSaveError,
    };
  }

  return {
    agentId,
    get sessionId() { return state.sessionId; },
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

function hasActiveRun(agentId) {
  return activeRuns.has(agentId);
}

function getActiveRun(agentId) {
  return activeRuns.get(agentId) || null;
}

function startRun({ agentId, sessionId, model, clientMessages, ws, execute }) {
  const run = createChatRun({ agentId, sessionId, model, clientMessages });
  if (ws) run.subscribe(ws, { sendSnapshot: false });
  activeRuns.set(agentId, run);
  const promise = Promise.resolve()
    .then(() => execute(run.channel))
    .finally(() => {
      if (activeRuns.get(agentId) === run) {
        activeRuns.delete(agentId);
      }
      run.subscribers.clear();
    });
  run.promise = promise;
  return run;
}

function attachSubscriber(agentId, ws, requestedSessionId = null) {
  const run = activeRuns.get(agentId);
  if (run) {
    if (requestedSessionId && run.sessionId && requestedSessionId !== run.sessionId) {
      sendSafe(ws, { type: 'run_other_session', activeSessionId: run.sessionId });
      return false;
    }
    run.subscribe(ws, { sendSnapshot: true });
    return true;
  }

  const recent = lastCompleted.get(agentId);
  if (recent && Date.now() - recent.finishedAt > RECENT_TTL_MS) {
    lastCompleted.delete(agentId);
  }
  const validRecent = lastCompleted.get(agentId);
  sendSafe(ws, {
    type: 'run_idle',
    ...(validRecent?.sessionId ? { sessionId: validRecent.sessionId } : {}),
  });
  return false;
}

function detachSubscriber(agentId, ws) {
  const run = activeRuns.get(agentId);
  if (run) run.unsubscribe(ws);
}

function stopRun(agentId) {
  const run = activeRuns.get(agentId);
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
