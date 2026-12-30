const crypto = require('crypto');
const db = require('../db');
const { readAgent, touchAgent, stripProviderPrefix } = require('./agentParser');
const { getToolDefinitions, executeTool, readMemory, readShared } = require('./agentTools');
const { getOllamaUrl } = require('./ollamaUrl');
const mcpManager = require('./mcpClient');
const activity = require('./activityTracker');
const providers = require('./providers');
const { buildSystemPrompt } = require('./systemPrompt');
const { runAgentLoop } = require('./agentLoop');
const { resolveContextBudget } = require('./contextManager');

const MAX_ROOM_TOOL_ROUNDS = 8;
const MAX_RESPONDERS_PER_TURN = 6;
const MAX_HANDOFF_HOPS = 2;
const MAX_ATTACHMENTS = 8;

function genId() {
  return crypto.randomBytes(6).toString('hex');
}

function safeParseJson(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}

function hydrateMembers(memberIds = []) {
  const seen = new Set();
  const members = [];
  for (const rawId of memberIds) {
    const id = String(rawId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const agent = readAgent(id);
    if (agent) {
      members.push({
        id: agent.id,
        name: agent.name,
        persona_role: agent.persona_role || '',
        personality: agent.personality || agent.description || '',
        avatar_color: agent.avatar_color || '#d97706',
        model: agent.model || '',
        tools: agent.tools || [],
        skills: agent.skills || [],
      });
    }
  }
  return members;
}

function deserializeMessage(row) {
  return {
    id: row.id,
    room_id: row.room_id,
    seq: row.seq,
    role: row.role,
    agent_id: row.agent_id || null,
    agent_name: row.agent_name || null,
    agent_role: row.agent_role || null,
    agent_color: row.agent_color || null,
    content: row.content || '',
    thinking: row.thinking || undefined,
    toolEvents: row.tool_events_json ? safeParseJson(row.tool_events_json, []) : undefined,
    timestamp: row.created_at,
  };
}

function serializeRoomRow(row, includeMessages = false) {
  if (!row) return null;
  const memberIds = safeParseJson(row.member_ids, []);
  const members = hydrateMembers(memberIds);
  const stats = db.prepare(`
    SELECT COUNT(*) AS count,
           (SELECT content FROM chat_room_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1) AS last_preview
    FROM chat_room_messages
    WHERE room_id = ?
  `).get(row.id, row.id);

  const room = {
    id: row.id,
    name: row.name,
    topic: row.topic || '',
    member_ids: members.map(m => m.id),
    members,
    message_count: stats?.count || 0,
    last_preview: stats?.last_preview ? String(stats.last_preview).slice(0, 120) : '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };

  if (includeMessages) {
    const rows = db.prepare(
      'SELECT * FROM chat_room_messages WHERE room_id = ? ORDER BY seq ASC',
    ).all(row.id);
    room.messages = rows.map(deserializeMessage);
  }
  return room;
}

function listRooms() {
  const rows = db.prepare('SELECT * FROM chat_rooms ORDER BY updated_at DESC').all();
  return rows.map(r => serializeRoomRow(r, false));
}

function getRoom(roomId) {
  const row = db.prepare('SELECT * FROM chat_rooms WHERE id = ?').get(roomId);
  return serializeRoomRow(row, true);
}

function createRoom({ name, topic = '', member_ids = [] }) {
  const id = genId();
  const now = Date.now();
  const cleanMemberIds = Array.from(new Set((member_ids || []).map(x => String(x || '').trim()).filter(Boolean)));
  db.prepare(`
    INSERT INTO chat_rooms (id, name, topic, member_ids, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, String(name).trim(), String(topic || '').trim(), JSON.stringify(cleanMemberIds), now, now);
  return getRoom(id);
}

function updateRoom(roomId, updates = {}) {
  const existing = db.prepare('SELECT * FROM chat_rooms WHERE id = ?').get(roomId);
  if (!existing) return null;
  const name = updates.name !== undefined ? String(updates.name).trim() : existing.name;
  const topic = updates.topic !== undefined ? String(updates.topic).trim() : (existing.topic || '');
  const memberIds = updates.member_ids !== undefined
    ? Array.from(new Set((updates.member_ids || []).map(x => String(x || '').trim()).filter(Boolean)))
    : safeParseJson(existing.member_ids, []);
  const now = Date.now();
  db.prepare(`
    UPDATE chat_rooms SET name = ?, topic = ?, member_ids = ?, updated_at = ?
    WHERE id = ?
  `).run(name, topic, JSON.stringify(memberIds), now, roomId);
  return getRoom(roomId);
}

function deleteRoom(roomId) {
  const res = db.prepare('DELETE FROM chat_rooms WHERE id = ?').run(roomId);
  return res.changes > 0;
}

function clearRoomMessages(roomId) {
  const existing = db.prepare('SELECT id FROM chat_rooms WHERE id = ?').get(roomId);
  if (!existing) return false;
  db.prepare('DELETE FROM chat_room_messages WHERE room_id = ?').run(roomId);
  db.prepare('UPDATE chat_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), roomId);
  return true;
}

function appendRoomMessage(roomId, msg) {
  const id = msg.id || genId();
  const now = msg.timestamp || Date.now();
  const tx = db.transaction(() => {
    const row = db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM chat_room_messages WHERE room_id = ?').get(roomId);
    const seq = (row?.max_seq || 0) + 1;
    const toolEventsJson = Array.isArray(msg.toolEvents) && msg.toolEvents.length > 0
      ? JSON.stringify(msg.toolEvents)
      : null;
    db.prepare(`
      INSERT INTO chat_room_messages (
        id, room_id, seq, role, agent_id, agent_name, agent_role, agent_color,
        content, thinking, tool_events_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      roomId,
      seq,
      msg.role,
      msg.agent_id || null,
      msg.agent_name || null,
      msg.agent_role || null,
      msg.agent_color || null,
      msg.content || '',
      msg.thinking || null,
      toolEventsJson,
      now,
    );
    db.prepare('UPDATE chat_rooms SET updated_at = ? WHERE id = ?').run(now, roomId);
    return db.prepare('SELECT * FROM chat_room_messages WHERE id = ?').get(id);
  });
  return deserializeMessage(tx());
}

// Extract mentioned member IDs from a user message (matches @Full Name or @FirstName).
function parseMentionedMemberIds(text, members = []) {
  const raw = String(text || '');
  if (!raw.includes('@') || !members.length) return [];
  const lower = raw.toLowerCase();
  const matches = [];

  for (const m of members) {
    const fullName = String(m.name || '').trim().toLowerCase();
    if (!fullName) continue;
    const firstName = fullName.split(/\s+/)[0];
    const candidates = [fullName, firstName].filter(c => c.length >= 2);
    let earliestIdx = -1;

    for (const token of candidates) {
      const needle = `@${token}`;
      let idx = lower.indexOf(needle);
      while (idx !== -1) {
        const beforeOk = idx === 0 || !/[a-z0-9_]/i.test(lower[idx - 1]);
        const afterChar = lower[idx + needle.length];
        const afterOk = !afterChar || !/[a-z0-9_-]/i.test(afterChar);
        if (beforeOk && afterOk) {
          earliestIdx = earliestIdx === -1 ? idx : Math.min(earliestIdx, idx);
          break;
        }
        idx = lower.indexOf(needle, idx + 1);
      }
    }

    if (earliestIdx !== -1) {
      matches.push({ id: m.id, index: earliestIdx });
    }
  }

  matches.sort((a, b) => a.index - b.index);
  return matches.map(m => m.id);
}

// Decide which room members reply to a user prompt, in turn order.
function selectResponders(room, userContent, explicitTargetIds = null) {
  const members = (room?.members || []).filter(m => Boolean(stripProviderPrefix(m.model)));
  if (!members.length) return [];

  if (Array.isArray(explicitTargetIds) && explicitTargetIds.length > 0) {
    const byId = new Map(members.map(m => [m.id, m]));
    const picked = explicitTargetIds.map(id => byId.get(id)).filter(Boolean);
    if (picked.length > 0) return picked.slice(0, MAX_RESPONDERS_PER_TURN);
  }

  const mentionedIds = parseMentionedMemberIds(userContent, members);
  if (mentionedIds.length > 0) {
    const byId = new Map(members.map(m => [m.id, m]));
    return mentionedIds.map(id => byId.get(id)).filter(Boolean).slice(0, MAX_RESPONDERS_PER_TURN);
  }

  return members.slice(0, MAX_RESPONDERS_PER_TURN);
}

function normalizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_ATTACHMENTS)) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || 'attachment').slice(0, 200);
    if (item.type === 'image' && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')) {
      out.push({ type: 'image', name, dataUrl: item.dataUrl, mimeType: String(item.mimeType || '') });
    } else if (item.type === 'text' && typeof item.content === 'string') {
      out.push({ type: 'text', name, content: item.content.slice(0, 200_000) });
    }
  }
  return out;
}

function buildUserDisplayContent(text, attachments) {
  const trimmed = String(text || '').trim();
  if (!attachments.length) return trimmed;
  const tags = attachments.map(a => `[${a.name}]`).join(' ');
  return trimmed ? `${trimmed}\n\n${tags}` : tags;
}

function buildUserProviderContent(text, attachments) {
  const trimmed = String(text || '').trim();
  const baseText = trimmed ? `[User]: ${trimmed}` : '[User] shared attachment(s):';
  if (!attachments.length) return baseText;

  const hasImage = attachments.some(a => a.type === 'image');
  if (!hasImage) {
    const fileBlocks = attachments
      .map(a => `[Attached file: ${a.name}]\n${a.content}`)
      .join('\n\n');
    return `${baseText}\n\n${fileBlocks}`;
  }

  const parts = [{ type: 'text', text: baseText }];
  for (const att of attachments) {
    if (att.type === 'image') {
      parts.push({ type: 'image_url', image_url: { url: att.dataUrl } });
    } else {
      parts.push({ type: 'text', text: `\n\n[Attached file: ${att.name}]\n${att.content}` });
    }
  }
  return parts;
}

// Convert room transcript into provider messages from the perspective of `currentAgent`.
// Other coworkers' replies are presented with clear speaker tags so each coworker
// naturally collaborates on top of prior teammates' work.
function buildRoomContextMessages(roomMessages, currentAgent, liveUserMessageId = null, liveUserProviderContent = null) {
  const out = [];
  for (const m of roomMessages || []) {
    if (!m?.content && m.id !== liveUserMessageId) continue;
    if (m.role === 'user') {
      if (liveUserMessageId && m.id === liveUserMessageId && liveUserProviderContent) {
        out.push({ role: 'user', content: liveUserProviderContent });
      } else {
        out.push({ role: 'user', content: `[User]: ${m.content}` });
      }
    } else if (m.role === 'assistant') {
      if (m.agent_id === currentAgent.id) {
        out.push({ role: 'assistant', content: m.content });
      } else {
        const speaker = m.agent_role ? `${m.agent_name} (${m.agent_role})` : (m.agent_name || 'Teammate');
        out.push({ role: 'user', content: `[${speaker}]: ${m.content}` });
      }
    }
  }
  return out;
}

function roomCharterBlock(room, currentAgent, queue, turnIndex) {
  const teammates = (room.members || [])
    .filter(m => m.id !== currentAgent.id)
    .map(m => `- ${m.name}${m.persona_role ? ` (${m.persona_role})` : ''}`)
    .join('\n');

  const upcoming = queue.slice(turnIndex + 1).map(item => item.member.name);

  return [
    `[Team Room: #${room.name}]`,
    room.topic ? `Room topic: ${room.topic}` : null,
    teammates ? `Other coworkers in this room:\n${teammates}` : 'You are the only coworker currently in this room.',
    'You are collaborating live in a shared group chat with the user and your teammates.',
    'Guidelines:',
    '- Respond in your own voice and specialty; do not prefix your reply with your own name.',
    '- Build on what teammates already said above instead of repeating it.',
    teammates ? '- If you specifically need another teammate in this room to follow up right away, tag them with @Name (only when genuinely needed).' : null,
    upcoming.length > 0
      ? `- After you finish, ${upcoming.join(', ')} will also respond — keep your contribution focused on your area so the team complements each other.`
      : '- Be concise, concrete, and directly actionable.',
  ].filter(Boolean).join('\n');
}

const DEFAULT_ROOM_DEPS = {
  getRoom,
  appendRoomMessage,
  readAgent,
  touchAgent,
  getToolDefinitions,
  executeTool,
  readMemory,
  readShared,
  getOllamaUrl,
  mcpManager,
  activity,
  streamChat: providers.streamChat,
};

function sendWs(ws, frame) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(frame));
  }
}

async function runRoomChatTurn(
  ws,
  roomId,
  { content, attachments: rawAttachments = [], targetAgentIds = null, reasoning = undefined } = {},
  deps = {},
) {
  const d = { ...DEFAULT_ROOM_DEPS, ...deps };
  const room = d.getRoom(roomId);
  if (!room) {
    sendWs(ws, { type: 'error', message: 'Room not found' });
    return;
  }

  const text = String(content || '').trim();
  const attachments = normalizeAttachments(rawAttachments);
  if (!text && attachments.length === 0) {
    sendWs(ws, { type: 'error', message: 'Message cannot be empty' });
    return;
  }

  const responders = selectResponders(room, text, targetAgentIds);
  if (!responders.length) {
    sendWs(ws, { type: 'error', message: 'Add at least one coworker with a configured model to this room.' });
    return;
  }

  // Persist a clean display version (filenames only, no raw base64 blobs) while
  // passing full multimodal/text attachment content to every coworker in this turn.
  const displayContent = buildUserDisplayContent(text, attachments);
  const liveUserProviderContent = buildUserProviderContent(text, attachments);
  const userMessage = d.appendRoomMessage(roomId, { role: 'user', content: displayContent });
  sendWs(ws, { type: 'room_user_message', message: userMessage });

  const transcript = [...(room.messages || []), userMessage];
  const modeledMembersById = new Map(
    (room.members || [])
      .filter(m => Boolean(stripProviderPrefix(m.model)))
      .map(m => [m.id, m]),
  );

  // Dynamic turn queue supports organic coworker-to-coworker @mention handoffs,
  // strictly capped by MAX_HANDOFF_HOPS and never re-invoking a speaker in the same turn.
  const queue = responders.map(member => ({ member, handoffFrom: null }));
  const queuedIds = new Set(responders.map(m => m.id));
  let handoffHops = 0;

  const abortCtrl = new AbortController();
  ws._abortCtrl = abortCtrl;

  try {
    for (let i = 0; i < queue.length; i++) {
      if (abortCtrl.signal.aborted) break;

      const { member, handoffFrom } = queue[i];
      const agent = d.readAgent(member.id) || member;
      const model = stripProviderPrefix(agent.model);
      if (!model) continue;

      d.touchAgent(agent.id);
      d.activity.setActive(agent.id);

      const upcomingNames = queue.slice(i + 1).map(item => item.member.name);
      sendWs(ws, {
        type: 'room_turn_start',
        agentId: agent.id,
        agentName: agent.name,
        agentRole: agent.persona_role || '',
        agentColor: agent.avatar_color || '#d97706',
        model,
        turnIndex: i,
        totalTurns: queue.length,
        upcomingNames,
        ...(handoffFrom ? { handoffFrom } : {}),
      });

      const ollamaUrl = d.getOllamaUrl();
      const numPredict = agent.max_tokens ?? 4096;
      const resolvedCtx = resolveContextBudget(model, agent.context_length);
      const reasoningOpt = typeof reasoning === 'boolean'
        ? reasoning
        : (agent.reasoning ? true : undefined);

      const enabledGroups = Array.isArray(agent.tools) ? [...agent.tools] : [];
      if (agent.skills?.length && !enabledGroups.includes('skills')) {
        enabledGroups.push('skills');
      }
      const tools = d.getToolDefinitions(enabledGroups);

      const memory = d.readMemory(agent.workspace);
      const shared = d.readShared(null);
      const identityAndMemory = buildSystemPrompt(agent, { mode: 'chat', agentId: agent.id, memory });
      const sharedBlock = shared
        ? `\n\n---\n[Shared blackboard — notes left by other agents]\n${shared}\n---`
        : '';
      const systemPrompt = `${identityAndMemory}${sharedBlock}\n\n---\n${roomCharterBlock(room, agent, queue, i)}`;
      const contextMessages = [
        { role: 'system', content: systemPrompt },
        ...buildRoomContextMessages(transcript, agent, userMessage.id, liveUserProviderContent),
      ];

      const inferenceOptions = {
        temperature: agent.temperature ?? 0.7,
        num_predict: numPredict,
        num_ctx: Math.max(resolvedCtx, numPredict + 4096),
        ...(reasoningOpt !== undefined ? { reasoning: reasoningOpt } : {}),
        metadata: { agent_id: agent.id, agent_name: agent.name || agent.id, room_id: roomId, source: 'room' },
      };

      const turnToolEvents = [];
      let turnThinking = '';
      let roundText = '';
      const priorParts = [];

      try {
        const outcome = await runAgentLoop({
          model,
          messages: contextMessages,
          tools,
          options: inferenceOptions,
          maxRounds: MAX_ROOM_TOOL_ROUNDS,
          signal: abortCtrl.signal,
          contextBudget: resolvedCtx,
          enableCompaction: true,
          gracefulWrapUp: true,
          nudgeOnEmpty: false,
          enableLoopBreakers: true,
          grindingHaltThreshold: Infinity,
          streamChat: d.streamChat,
          executeTool: (toolName, toolArgs, { allowedToolNames, signal }) =>
            d.executeTool(toolName, toolArgs, agent.id, ollamaUrl, 0, agent.workspace, null, ws, undefined, signal, null, allowedToolNames),
          onContent: (delta) => {
            roundText += delta;
            sendWs(ws, { type: 'chunk', agentId: agent.id, content: delta });
          },
          onThinking: (delta) => {
            turnThinking += delta;
            sendWs(ws, { type: 'chunk', agentId: agent.id, content: delta, kind: 'thinking' });
          },
          onRoundPartial: () => {
            if (roundText.trim()) priorParts.push(roundText.trim());
            roundText = '';
            sendWs(ws, { type: 'done_partial', agentId: agent.id });
          },
          onToolCall: (tc, toolArgs) => {
            const toolName = tc.function?.name;
            const serverName = d.mcpManager.isMcpTool(toolName) ? d.mcpManager.getServerName(toolName) : null;
            turnToolEvents.push({ id: tc.id, name: toolName, args: toolArgs, result: null, serverName });
            sendWs(ws, { type: 'tool_call', agentId: agent.id, id: tc.id, name: toolName, args: toolArgs, serverName });
          },
          onToolResult: (tc, result) => {
            const match = turnToolEvents.find(t => (tc.id != null ? t.id === tc.id : t.name === tc.function?.name) && t.result === null);
            if (match) match.result = result;
            sendWs(ws, { type: 'tool_result', agentId: agent.id, id: tc.id, name: tc.function?.name, result });
          },
          onCompacted: (info) => {
            sendWs(ws, { type: 'context_compacted', agentId: agent.id, ...info });
          },
        });

        const finalPart = (roundText || outcome.text || '').trim();
        const assistantText = [...priorParts, finalPart].filter(Boolean).join('\n\n');
        const savedToolEvents = turnToolEvents.map(({ name, args, result, serverName }) => ({
          name, args, result, ...(serverName ? { serverName } : {}),
        }));

        if (assistantText || savedToolEvents.length > 0) {
          const savedMsg = d.appendRoomMessage(roomId, {
            role: 'assistant',
            agent_id: agent.id,
            agent_name: agent.name,
            agent_role: agent.persona_role || '',
            agent_color: agent.avatar_color || '#d97706',
            content: assistantText,
            thinking: turnThinking || undefined,
            toolEvents: savedToolEvents.length ? savedToolEvents : undefined,
          });
          transcript.push(savedMsg);
          sendWs(ws, {
            type: 'room_turn_done',
            agentId: agent.id,
            message: savedMsg,
            truncated: outcome.finishReason === 'length',
          });

          // Organic coworker-to-coworker @mention handoff (capped & loop-safe).
          if (!abortCtrl.signal.aborted && assistantText && handoffHops < MAX_HANDOFF_HOPS) {
            const taggedIds = parseMentionedMemberIds(assistantText, room.members || []);
            for (const taggedId of taggedIds) {
              if (handoffHops >= MAX_HANDOFF_HOPS || queue.length >= MAX_RESPONDERS_PER_TURN) break;
              if (queuedIds.has(taggedId)) continue;
              const targetMember = modeledMembersById.get(taggedId);
              if (!targetMember) continue;
              queuedIds.add(taggedId);
              queue.push({ member: targetMember, handoffFrom: agent.name });
              handoffHops += 1;
            }
          }
        } else {
          sendWs(ws, { type: 'room_turn_done', agentId: agent.id, message: null });
        }
      } finally {
        d.activity.setIdle(agent.id);
      }
    }

    if (abortCtrl.signal.aborted) {
      sendWs(ws, { type: 'stopped' });
    } else {
      sendWs(ws, { type: 'room_done', roomId });
    }
  } catch (err) {
    if (err.name === 'AbortError' || abortCtrl.signal.aborted) {
      sendWs(ws, { type: 'stopped' });
    } else {
      sendWs(ws, { type: 'error', message: err.message });
    }
  } finally {
    ws._abortCtrl = null;
  }
}

module.exports = {
  listRooms,
  getRoom,
  createRoom,
  updateRoom,
  deleteRoom,
  clearRoomMessages,
  appendRoomMessage,
  parseMentionedMemberIds,
  selectResponders,
  buildRoomContextMessages,
  runRoomChatTurn,
};
