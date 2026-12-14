const fs   = require('fs');
const path = require('path');
const { readAgent, listAgents } = require('./agentParser');
const db = require('../db');
const { logSwallowed } = require('./logSwallowed');

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function getSessionsDir(agentId) {
  const agent = readAgent(agentId);
  if (!agent?.workspace) return null;
  return path.join(agent.workspace, 'sessions');
}

function resolveSessionFile(dir, sessId) {
  const clean = String(sessId || '');
  if (!SESSION_ID_RE.test(clean)) return null;
  const root = path.resolve(dir);
  const candidate = path.resolve(root, `${clean}.jsonl`);
  if (!candidate.startsWith(root + path.sep)) return null;
  return candidate;
}

function safeJson(raw, fallback = null) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// Normalize a raw legacy JSONL line into {role, content, tool_calls, timestamp}.
function normalizeLine(raw) {
  try {
    const obj = JSON.parse(raw);
    if (obj.type === 'message' && obj.message) {
      const m = obj.message;
      let content = '';
      const tool_calls = [];
      if (typeof m.content === 'string') {
        content = m.content;
      } else if (Array.isArray(m.content)) {
        for (const block of m.content) {
          if (block.type === 'text')     content += block.text || '';
          if (block.type === 'toolCall') tool_calls.push(block);
        }
      }
      const normalRole = m.role === 'toolResult' ? 'tool' : m.role;
      return { role: normalRole, content, tool_calls: tool_calls.length ? tool_calls : undefined, timestamp: new Date(obj.timestamp).getTime() };
    }
    if (obj.role && typeof obj.content === 'string') return obj;
  } catch (e) { logSwallowed('sessionReader:parseLine', e); }
  return null;
}

function rowToTranscriptMessage(row) {
  const toolCalls = safeJson(row.tool_calls_json, null);
  const stats = safeJson(row.stats_json, null);
  return {
    role: row.role,
    content: row.content || '',
    ...(row.thinking ? { thinking: row.thinking } : {}),
    ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
    ...(row.tool_call_id ? { tool_call_id: row.tool_call_id } : {}),
    ...(row.tool_name ? { name: row.tool_name } : {}),
    ...(stats ? { stats } : {}),
    timestamp: row.timestamp,
  };
}

// Build UI-friendly display messages (user + assistant, with toolEvents paired
// from tool_calls + tool results) from a lossless transcript.
function transcriptToDisplayMessages(transcript = []) {
  const toolResultsById = new Map();
  for (const m of transcript) {
    if (m.role === 'tool' && m.tool_call_id) {
      toolResultsById.set(m.tool_call_id, safeJson(m.content, m.content));
    }
  }
  const out = [];
  for (const m of transcript) {
    if (m.role === 'tool' || m.role === 'system') continue;
    const item = {
      role: m.role,
      content: m.content || '',
      timestamp: m.timestamp,
      ...(m.thinking ? { thinking: m.thinking } : {}),
      ...(m.stats ? { stats: m.stats } : {}),
    };
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      item.tool_calls = m.tool_calls;
      item.toolEvents = m.tool_calls.map(tc => {
        const name = tc.function?.name || tc.name || 'tool';
        const args = tc.function?.arguments ?? tc.arguments ?? {};
        const result = tc.id ? toolResultsById.get(tc.id) : undefined;
        return { id: tc.id, name, args, result, done: true };
      });
    }
    out.push(item);
  }
  return out;
}

function readLegacyJsonlSession(agentId, sessId) {
  const dir = getSessionsDir(agentId);
  if (!dir) return null;
  const file = resolveSessionFile(dir, sessId);
  if (!file || !fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
  const transcript = lines.map(normalizeLine).filter(Boolean);
  const stat = fs.statSync(file);
  const messages = transcriptToDisplayMessages(transcript);
  return {
    id: sessId,
    agent_id: agentId,
    messages,
    transcript,
    message_count: messages.length,
    created_at: stat.birthtimeMs || stat.ctimeMs,
    modified_at: stat.mtimeMs,
  };
}

function listLegacyJsonlSessions(agentId, existingIds) {
  const dir = getSessionsDir(agentId);
  if (!dir || !fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  const out = [];
  for (const file of files) {
    const sessId = file.replace('.jsonl', '');
    if (existingIds.has(sessId) || !SESSION_ID_RE.test(sessId)) continue;
    const stat = fs.statSync(path.join(dir, file));
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').filter(Boolean);
    const messages = lines.map(normalizeLine).filter(Boolean);
    const userMsgs = messages.filter(m => m.role === 'user');
    const toolsUsed = [...new Set(messages.flatMap(m => (m.tool_calls || []).map(t => t.function?.name || t.name)).filter(Boolean))];
    const firstUser = userMsgs[0]?.content || '';
    const preview = firstUser.length > 60 ? firstUser.slice(0, 60).trimEnd() + '…' : firstUser;
    const meta = db.prepare('SELECT title FROM sessions_meta WHERE agent_id = ? AND session_id = ?').get(agentId, sessId);
    out.push({
      id: sessId,
      agent_id: agentId,
      title: meta?.title || null,
      preview,
      message_count: messages.length,
      user_message_count: userMsgs.length,
      tools_used: toolsUsed,
      created_at: stat.birthtimeMs || stat.ctimeMs,
      modified_at: stat.mtimeMs,
    });
  }
  return out;
}

function listSessions(agentId) {
  const rows = db.prepare(`
    SELECT s.id, s.agent_id, COALESCE(m.title, s.title) AS title,
           s.created_at, s.updated_at,
           s.total_input_tokens, s.total_output_tokens, s.total_cached_tokens
    FROM chat_sessions s
    LEFT JOIN sessions_meta m ON m.agent_id = s.agent_id AND m.session_id = s.id
    WHERE s.agent_id = ?
    ORDER BY s.updated_at DESC
  `).all(agentId);

  const seen = new Set(rows.map(r => r.id));
  const msgStmt = db.prepare(`
    SELECT role, content, tool_calls_json, tool_name
    FROM chat_messages
    WHERE agent_id = ? AND session_id = ?
    ORDER BY seq ASC
  `);

  const dbSessions = rows.map(r => {
    const msgs = msgStmt.all(agentId, r.id);
    const displayMsgs = msgs.filter(m => m.role === 'user' || m.role === 'assistant');
    const userMsgs = msgs.filter(m => m.role === 'user');
    const toolsUsed = new Set();
    for (const m of msgs) {
      if (m.tool_name) toolsUsed.add(m.tool_name);
      const tcs = safeJson(m.tool_calls_json, []);
      if (Array.isArray(tcs)) {
        for (const tc of tcs) {
          const name = tc?.function?.name || tc?.name;
          if (name) toolsUsed.add(name);
        }
      }
    }
    const firstUser = userMsgs[0]?.content || '';
    const preview = firstUser.length > 60 ? firstUser.slice(0, 60).trimEnd() + '…' : firstUser;
    return {
      id: r.id,
      agent_id: agentId,
      title: r.title || null,
      preview,
      message_count: displayMsgs.length,
      user_message_count: userMsgs.length,
      tools_used: [...toolsUsed],
      total_input_tokens: r.total_input_tokens || 0,
      total_output_tokens: r.total_output_tokens || 0,
      total_cached_tokens: r.total_cached_tokens || 0,
      created_at: r.created_at,
      modified_at: r.updated_at,
    };
  });

  const legacy = listLegacyJsonlSessions(agentId, seen);
  return [...dbSessions, ...legacy].sort((a, b) => b.modified_at - a.modified_at);
}

function getSession(agentId, sessId) {
  const clean = String(sessId || '');
  if (!SESSION_ID_RE.test(clean)) return null;

  const session = db.prepare(`
    SELECT s.id, s.agent_id, COALESCE(m.title, s.title) AS title,
           s.created_at, s.updated_at,
           s.total_input_tokens, s.total_output_tokens, s.total_cached_tokens
    FROM chat_sessions s
    LEFT JOIN sessions_meta m ON m.agent_id = s.agent_id AND m.session_id = s.id
    WHERE s.agent_id = ? AND s.id = ?
  `).get(agentId, clean);

  if (session) {
    const rows = db.prepare(`
      SELECT role, content, thinking, tool_calls_json, tool_call_id, tool_name, stats_json, timestamp
      FROM chat_messages
      WHERE agent_id = ? AND session_id = ?
      ORDER BY seq ASC
    `).all(agentId, clean);
    const transcript = rows.map(rowToTranscriptMessage);
    const messages = transcriptToDisplayMessages(transcript);
    return {
      id: session.id,
      agent_id: agentId,
      title: session.title || null,
      messages,
      transcript,
      message_count: messages.length,
      total_input_tokens: session.total_input_tokens || 0,
      total_output_tokens: session.total_output_tokens || 0,
      total_cached_tokens: session.total_cached_tokens || 0,
      created_at: session.created_at,
      modified_at: session.updated_at,
    };
  }

  return readLegacyJsonlSession(agentId, clean);
}

function deleteSession(agentId, sessId) {
  const clean = String(sessId || '');
  if (!SESSION_ID_RE.test(clean)) return;
  db.prepare('DELETE FROM chat_sessions WHERE agent_id = ? AND id = ?').run(agentId, clean);
  const dir = getSessionsDir(agentId);
  if (dir) {
    const file = resolveSessionFile(dir, clean);
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
  }
}

function searchSessions(query, agentId) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const like = `%${q.replace(/[%_]/g, '\\$&')}%`;

  // Indexed SQLite search first
  const matchingPairs = agentId
    ? db.prepare(`
        SELECT DISTINCT agent_id, session_id
        FROM chat_messages
        WHERE agent_id = ? AND LOWER(content) LIKE ? ESCAPE '\\'
      `).all(agentId, like)
    : db.prepare(`
        SELECT DISTINCT agent_id, session_id
        FROM chat_messages
        WHERE LOWER(content) LIKE ? ESCAPE '\\'
      `).all(like);

  const results = [];
  const seen = new Set();

  for (const pair of matchingPairs) {
    const key = `${pair.agent_id}:${pair.session_id}`;
    seen.add(key);
    const full = getSession(pair.agent_id, pair.session_id);
    if (!full) continue;
    const matches = full.messages.filter(m => m.content?.toLowerCase().includes(q));
    if (matches.length > 0) {
      const userMsgs = full.messages.filter(m => m.role === 'user');
      const firstUser = userMsgs[0]?.content || '';
      results.push({
        id: full.id,
        agent_id: full.agent_id,
        title: full.title || null,
        preview: firstUser.length > 60 ? firstUser.slice(0, 60).trimEnd() + '…' : firstUser,
        message_count: full.message_count,
        user_message_count: userMsgs.length,
        created_at: full.created_at,
        modified_at: full.modified_at,
        matches,
      });
    }
  }

  // Merge any legacy .jsonl sessions not yet in SQLite
  const agentIds = agentId ? [agentId] : listAgents().map(a => a.id);
  for (const aid of agentIds) {
    const existingIds = new Set(
      db.prepare('SELECT id FROM chat_sessions WHERE agent_id = ?').all(aid).map(r => r.id),
    );
    const legacy = listLegacyJsonlSessions(aid, existingIds);
    for (const sess of legacy) {
      const key = `${aid}:${sess.id}`;
      if (seen.has(key)) continue;
      const full = readLegacyJsonlSession(aid, sess.id);
      if (!full) continue;
      const matches = full.messages.filter(m => m.content?.toLowerCase().includes(q));
      if (matches.length > 0) results.push({ ...sess, matches });
    }
  }

  return results.sort((a, b) => (b.modified_at || 0) - (a.modified_at || 0));
}

module.exports = {
  listSessions,
  getSession,
  deleteSession,
  searchSessions,
  transcriptToDisplayMessages,
};
