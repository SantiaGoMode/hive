const fs   = require('fs');
const path = require('path');
const db   = require('../db');
const { readAgent } = require('./agentParser');
const activity = require('./activityTracker');

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function assertSafeSessionId(sessionId) {
  const clean = String(sessionId || '');
  if (!SESSION_ID_RE.test(clean)) {
    throw new Error('Invalid session id');
  }
  return clean;
}

function getSessionsDir(agentId) {
  const agent = readAgent(agentId);
  if (!agent) throw new Error(`Agent ${agentId} not found`);
  if (!agent.workspace) throw new Error(`Agent ${agentId} has no workspace configured`);

  const dir = path.join(agent.workspace, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function normalizeTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(p => p && p.type === 'text')
      .map(p => p.text || '')
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : String(content);
}

// Persist a full lossless chat transcript (user, assistant with thinking/tool_calls/stats,
// and tool results) transactionally into SQLite. Preserves original message timestamps.
function saveSession(agentId, sessionId, messages = []) {
  const cleanId = assertSafeSessionId(sessionId);
  const agent = readAgent(agentId);
  if (!agent) throw new Error(`Agent ${agentId} not found`);

  const now = Date.now();
  const storable = (messages || []).filter(m => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'));

  let totalInput = 0;
  let totalOutput = 0;
  let totalCached = 0;
  for (const m of storable) {
    if (m.stats) {
      totalInput += Number(m.stats.input_tokens) || 0;
      totalOutput += Number(m.stats.output_tokens) || 0;
      totalCached += Number(m.stats.cached_input_tokens) || 0;
    }
  }

  const createdAt = storable[0]?.timestamp || now;
  const tx = db.transaction(() => {
    const existing = db.prepare('SELECT created_at, title FROM chat_sessions WHERE agent_id=? AND id=?').get(agentId, cleanId);
    const meta = db.prepare('SELECT title FROM sessions_meta WHERE agent_id=? AND session_id=?').get(agentId, cleanId);
    const title = existing?.title || meta?.title || null;
    db.prepare(`
      INSERT INTO chat_sessions (id, agent_id, title, created_at, updated_at, total_input_tokens, total_output_tokens, total_cached_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, id) DO UPDATE SET
        updated_at = excluded.updated_at,
        title = COALESCE(chat_sessions.title, excluded.title),
        total_input_tokens = excluded.total_input_tokens,
        total_output_tokens = excluded.total_output_tokens,
        total_cached_tokens = excluded.total_cached_tokens
    `).run(cleanId, agentId, title, existing?.created_at || createdAt, now, totalInput, totalOutput, totalCached);

    db.prepare('DELETE FROM chat_messages WHERE agent_id=? AND session_id=?').run(agentId, cleanId);

    const insert = db.prepare(`
      INSERT INTO chat_messages
        (agent_id, session_id, seq, role, content, thinking, tool_calls_json, tool_call_id, tool_name, stats_json, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    storable.forEach((m, idx) => {
      const toolCalls = Array.isArray(m.tool_calls) && m.tool_calls.length
        ? m.tool_calls
        : (Array.isArray(m.toolEvents) && m.toolEvents.length
          ? m.toolEvents.map(te => ({
              id: te.id || undefined,
              function: { name: te.name, arguments: te.args ?? {} },
            }))
          : null);
      insert.run(
        agentId,
        cleanId,
        idx,
        m.role,
        normalizeTextContent(m.content),
        typeof m.thinking === 'string' && m.thinking ? m.thinking : null,
        toolCalls ? JSON.stringify(toolCalls) : null,
        m.tool_call_id || m.toolCallId || null,
        m.name || m.toolName || null,
        m.stats ? JSON.stringify(m.stats) : null,
        Number(m.timestamp) || now,
      );
    });
  });

  tx();
  activity.sessionSaved(agentId, cleanId);
}

function newSessionId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

module.exports = { saveSession, newSessionId, getSessionsDir, assertSafeSessionId };
