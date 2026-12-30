const { WebSocketServer } = require('ws');
const { readAgent, touchAgent, stripProviderPrefix } = require('./agentParser');
const { getToolDefinitions, executeTool, readMemory, readShared } = require('./agentTools');
const { saveSession, newSessionId } = require('./sessionWriter');
const { getSession } = require('./sessionReader');
const { getOllamaUrl } = require('./ollamaUrl');
const mcpManager = require('./mcpClient');
const activity = require('./activityTracker');
const providers = require('./providers');
const { hasValidAuth, isAllowedOrigin, rejectSocket } = require('./auth');
const { buildSystemPrompt, formatCurrentDate } = require('./systemPrompt');
const { runAgentLoop } = require('./agentLoop');
const { resolveContextBudget } = require('./contextManager');
const { createChiefTurn } = require('./chiefOfStaff');
const { runRoomChatTurn } = require('./rooms');
const chatRuns = require('./chatRuns');
const roomRuns = require('./roomRuns');

const MAX_TOOL_ROUNDS = 25;

// Collaborators for runChatLoop — overridable via `deps` in unit tests so the
// loop can be exercised directly without a real DB, MCP manager, or model.
const DEFAULT_DEPS = {
  readAgent, getToolDefinitions, executeTool, saveSession, getSession, newSessionId,
  readMemory, readShared, getOllamaUrl, mcpManager, activity,
  streamChat: providers.streamChat,
};

// Stream one model round directly (exported for unit tests).
async function streamRound(ws, messages, model, tools, signal, options = {}, streamChat = DEFAULT_DEPS.streamChat) {
  let text = '';
  let thinking = '';
  let reasoningMetadata = null;
  const toolCalls = [];
  let doneReason = 'stop';
  let stats = null;

  for await (const ev of streamChat(model, { messages, tools, options, signal })) {
    if (ev.type === 'content') {
      text += ev.delta;
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'chunk', content: ev.delta }));
    } else if (ev.type === 'thinking') {
      if (ev.delta) {
        thinking += ev.delta;
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'chunk', content: ev.delta, kind: 'thinking' }));
      }
      if (ev.providerMetadata) {
        reasoningMetadata = { ...(reasoningMetadata || {}), ...ev.providerMetadata };
      }
    } else if (ev.type === 'tool_call') {
      toolCalls.push(ev.call);
    } else if (ev.type === 'done') {
      doneReason = ev.reason || 'stop';
      stats = ev.stats;
    }
  }

  return { text, thinking, reasoningMetadata, toolCalls, doneReason, stats };
}

function toSessionContent(content) {
  if (Array.isArray(content)) {
    return content
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .filter(Boolean)
      .join('\n');
  }
  return typeof content === 'string' ? content : String(content || '');
}

// Normalize a lossless turn transcript (user, assistant[thinking,tool_calls,stats],
// and tool results) for persistence while preserving original message timestamps.
function buildSaveableMessages(messages, assistantText = null, fallbackTimestamp = Date.now()) {
  const out = (messages || [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'))
    .map(m => ({
      role: m.role,
      content: toSessionContent(m.content),
      ...(m.thinking ? { thinking: m.thinking } : {}),
      ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
      ...(m.name ? { name: m.name } : {}),
      ...(m.stats ? { stats: m.stats } : {}),
      timestamp: m.timestamp || fallbackTimestamp,
    }));
  if (assistantText != null) {
    out.push({ role: 'assistant', content: assistantText, timestamp: fallbackTimestamp });
  }
  return out;
}

// Hydrate canonical server-stored transcript when continuing a persisted session
// so loaded skills, tool results, and thinking blocks survive across chat turns.
function hydrateMessages(agentId, sessionId, clientMessages, getSessionFn) {
  if (!sessionId || typeof getSessionFn !== 'function' || !Array.isArray(clientMessages) || clientMessages.length === 0) {
    return clientMessages || [];
  }
  try {
    const existing = getSessionFn(agentId, sessionId);
    if (existing?.transcript?.length && clientMessages[clientMessages.length - 1]?.role === 'user') {
      const latestUser = clientMessages[clientMessages.length - 1];
      return [...existing.transcript, { ...latestUser, timestamp: latestUser.timestamp || Date.now() }];
    }
  } catch { /* fall back to clientMessages */ }
  return clientMessages;
}

async function runChatLoop(ws, agentId, clientMessages, model, sessionId, deps = {}, chatOptions = {}) {
  const {
    readAgent, getToolDefinitions, executeTool, saveSession, getSession, newSessionId,
    readMemory, readShared, getOllamaUrl, mcpManager, activity, streamChat,
  } = { ...DEFAULT_DEPS, ...deps };

  const agent = readAgent(agentId);
  const ollamaUrl = getOllamaUrl();

  const numPredict = agent?.max_tokens ?? 4096;
  const resolvedCtx = resolveContextBudget(model, agent?.context_length);

  const reasoningOpt = typeof chatOptions.reasoning === 'boolean'
    ? chatOptions.reasoning
    : (agent?.reasoning ? true : undefined);

  const inferenceOptions = {
    temperature: agent?.temperature ?? 0.7,
    num_predict: numPredict,
    // For Ollama, ensure num_ctx fits both output and generous input headroom.
    num_ctx: Math.max(resolvedCtx, numPredict + 4096),
    ...(reasoningOpt !== undefined ? { reasoning: reasoningOpt } : {}),
    metadata: { agent_id: agentId, agent_name: agent?.name || agentId, session: sessionId || '', source: 'chat' },
  };

  // Build tool list based on enabled groups; auto-enable runtime skill loader when skills are attached.
  const enabledGroups = Array.isArray(agent?.tools) ? [...agent.tools] : [];
  if (agent?.skills?.length && !enabledGroups.includes('skills')) {
    enabledGroups.push('skills');
  }
  const chief = createChiefTurn(agent, { ollamaUrl, ws, runWorker: deps.runWorker });
  const baseTools = getToolDefinitions(enabledGroups);
  const chiefToolNames = new Set((chief?.definitions || []).map(t => t.function?.name).filter(Boolean));
  const tools = [
    ...baseTools.filter(t => !chiefToolNames.has(t.function?.name)),
    ...(chief?.definitions || []),
  ];

  const memory = readMemory(agent?.workspace);
  const shared = readShared(null);

  const identityAndMemory = buildSystemPrompt(agent, {
    mode: 'chat',
    agentId,
    memory,
    currentDate: formatCurrentDate(),
  });
  const sharedBlock = shared
    ? `\n\n---\n[Shared blackboard — notes left by other agents]\n${shared}\n---`
    : '';
  const basePrompt = identityAndMemory + sharedBlock;

  // Concise high-level tool guidance (MCP tools are already provided as structured
  // function schemas — no duplicate Markdown tool catalog in the system prompt).
  const toolLines = chief ? [chief.guidance] : [];
  if (enabledGroups.includes('web_search')) {
    toolLines.push(
      `For current events, recent facts, or live data, call web_search — do not guess from memory. Use web_fetch when a URL is known.`,
    );
  }
  if (enabledGroups.includes('agent_tools')) {
    toolLines.push(
      `Use agent management, pipeline, and schedule tools (list_schedules / create_schedule / delete_schedule / toggle_schedule) when managing agents or automation.`,
    );
  }
  if (enabledGroups.includes('memory')) {
    toolLines.push(`Use save_memory proactively when the user shares durable preferences, facts, or goals.`);
  }
  const systemContent = basePrompt + (toolLines.length ? `\n\n${toolLines.join(' ')}` : '');

  const activeSessionId = sessionId || newSessionId();
  const hydrated = hydrateMessages(agentId, sessionId, clientMessages, getSession);
  const initialMessages = [
    { role: 'system', content: systemContent },
    ...hydrated,
  ];

  const ctrl = new AbortController();
  ws._abortCtrl = ctrl;

  activity.setActive(agentId, activeSessionId);
  try {
    const outcome = await runAgentLoop({
      model,
      messages: initialMessages,
      tools,
      options: inferenceOptions,
      maxRounds: MAX_TOOL_ROUNDS,
      signal: ctrl.signal,
      contextBudget: resolvedCtx,
      enableCompaction: true,
      gracefulWrapUp: true,
      nudgeOnEmpty: Boolean(chief),
      emptyNudgePrompt: chief
        ? 'Review the team tool results above and write your final combined answer to the user now. If any assignment failed, explain honestly what happened or retry with corrected arguments.'
        : null,
      enableLoopBreakers: true,
      grindingHaltThreshold: Infinity,
      canRunInParallel: chief?.canRunInParallel || null,
      streamChat,
      executeTool: (toolName, toolArgs, { allowedToolNames, signal, toolCall }) => {
        if (chief?.handles(toolName) && allowedToolNames.has(toolName)) {
          return chief.execute(toolName, toolArgs, signal, toolCall);
        }
        return executeTool(toolName, toolArgs, agentId, ollamaUrl, 0, agent?.workspace, null, ws, undefined, signal, null, allowedToolNames);
      },
      onContent: (delta) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'chunk', content: delta }));
        }
      },
      onThinking: (delta) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'chunk', content: delta, kind: 'thinking' }));
        }
      },
      onRoundPartial: () => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'done_partial' }));
      },
      onToolCall: (tc, toolArgs) => {
        if (ws.readyState === ws.OPEN) {
          const toolName = tc.function?.name;
          const serverName = mcpManager.isMcpTool(toolName) ? mcpManager.getServerName(toolName) : null;
          ws.send(JSON.stringify({ type: 'tool_call', id: tc.id, name: toolName, args: toolArgs, serverName }));
        }
      },
      onToolResult: (tc, result) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'tool_result', id: tc.id, name: tc.function?.name, result }));
        }
      },
      onCompacted: (info) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'context_compacted', ...info }));
        }
      },
    });

    if (outcome.finishReason === 'max_rounds' && !outcome.text) {
      try {
        const saveable = buildSaveableMessages(outcome.messages);
        if (saveable.length > 0) saveSession(agentId, activeSessionId, saveable);
      } catch { /* best-effort save of completed tool steps */ }
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({
          type: 'error',
          message: `Stopped after ${MAX_TOOL_ROUNDS} tool-call rounds without a final answer.`,
        }));
      }
      return;
    }

    const emitStats = outcome.lastRoundStats || (outcome.stats?.input_tokens != null ? outcome.stats : null);
    if (emitStats && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'stats', ...emitStats }));
    }

    let savedSession = false;
    try {
      const saveable = buildSaveableMessages(outcome.messages);
      saveSession(agentId, activeSessionId, saveable);
      savedSession = true;
    } catch (err) {
      console.error('[hive] failed to save chat session', {
        agentId,
        sessionId: activeSessionId,
        error: err.message,
      });
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({
          type: 'session_save_error',
          message: 'Response generated, but Hive could not save it to chat history.',
          detail: err.message,
        }));
      }
    }

    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({
        type: 'done',
        truncated: outcome.finishReason === 'length',
        ...(savedSession ? { sessionId: activeSessionId } : {}),
      }));
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      let savedPartial = false;
      const partial = Array.isArray(err.partialTranscript) ? err.partialTranscript : null;
      const hasAssistantProgress = partial && partial.length > initialMessages.length;
      if (hasAssistantProgress) {
        try {
          saveSession(agentId, activeSessionId, buildSaveableMessages(partial));
          savedPartial = true;
        } catch { /* ignore save error on manual abort */ }
      }
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({
          type: 'stopped',
          ...(savedPartial ? { sessionId: activeSessionId } : {}),
        }));
      }
    } else {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', message: err.message }));
    }
  } finally {
    ws._abortCtrl = null;
    activity.setIdle(agentId, activeSessionId);
  }
}

function createWebSocketServer(server, authOptions = {}) {
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols) {
      return Array.from(protocols).find(protocol => protocol.startsWith('hive-auth.')) || false;
    },
  });

  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws/activity' || req.url.startsWith('/ws/chat') || req.url.startsWith('/ws/room')) {
      if (!isAllowedOrigin(req.headers.origin, authOptions)) {
        return rejectSocket(socket, 403, 'Origin is not allowed');
      }
      if (!hasValidAuth(req, authOptions)) {
        return rejectSocket(socket, 401, 'Hive authentication is required');
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, req) => {
    const url     = new URL(req.url, 'http://localhost');
    if (url.pathname === '/ws/activity') {
      activity.subscribeSocket(ws);
      return;
    }
    const isRoom  = url.pathname.startsWith('/ws/room/');
    const targetId = url.pathname.split('/').pop();

    ws.on('message', async (data) => {
      let payload;
      try { payload = JSON.parse(data); } catch { return; }

      if (payload.type === 'stop') {
        if (isRoom) {
          roomRuns.stopRun(targetId);
          if (ws._abortCtrl) { ws._abortCtrl.abort(); ws._abortCtrl = null; }
        } else {
          chatRuns.stopRun(targetId);
          if (ws._abortCtrl) { ws._abortCtrl.abort(); ws._abortCtrl = null; }
        }
        return;
      }

      if (payload.type === 'attach') {
        if (isRoom) {
          roomRuns.attachSubscriber(targetId, ws);
        } else {
          chatRuns.attachSubscriber(targetId, ws, payload.sessionId || null);
        }
        return;
      }

      if (isRoom && payload.type === 'room_chat') {
        if (roomRuns.hasActiveRun(targetId)) {
          ws.send(JSON.stringify({ type: 'error', message: 'A team response is already in progress. Stop it before sending another message.' }));
          return;
        }
        const run = roomRuns.startRun({
          roomId: targetId,
          ws,
          execute: (channel) => runRoomChatTurn(channel, targetId, {
            content: payload.content,
            attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
            targetAgentIds: Array.isArray(payload.targetAgentIds) ? payload.targetAgentIds : null,
            ...(typeof payload.reasoning === 'boolean' ? { reasoning: payload.reasoning } : {}),
          }),
        });
        await run.promise;
        return;
      }

      if (!isRoom && payload.type === 'chat') {
        if (chatRuns.hasActiveRun(targetId)) {
          ws.send(JSON.stringify({ type: 'error', message: 'A response is already in progress. Stop it before sending another message.' }));
          return;
        }
        touchAgent(targetId);
        const model = stripProviderPrefix(payload.model || readAgent(targetId)?.model);
        if (!model) {
          ws.send(JSON.stringify({ type: 'error', message: 'No model configured for this agent' }));
          return;
        }
        const activeSessionId = payload.sessionId || newSessionId();
        const run = chatRuns.startRun({
          agentId: targetId,
          sessionId: activeSessionId,
          model,
          clientMessages: payload.messages,
          ws,
          execute: (channel) => runChatLoop(channel, targetId, payload.messages, model, activeSessionId, {}, {
            ...(typeof payload.reasoning === 'boolean' ? { reasoning: payload.reasoning } : {}),
          }),
        });
        await run.promise;
      }
    });

    ws.on('close', () => {
      if (isRoom) {
        // Navigating away or switching tabs must not kill an in-flight room turn;
        // detach this viewer so coworkers finish thinking/replying in the background.
        roomRuns.detachSubscriber(targetId, ws);
      } else {
        // Navigating away or dropping a tab must not kill an in-flight turn;
        // detach this viewer so the agent & parallel coworkers finish cleanly.
        chatRuns.detachSubscriber(targetId, ws);
      }
    });
  });

  return wss;
}

module.exports = { createWebSocketServer, buildSaveableMessages, runChatLoop, streamRound, MAX_TOOL_ROUNDS };
