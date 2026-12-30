const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { chiefProfile } = require('../lib/chiefOfStaff');
const { z } = require('zod');
const { CHIEF_ID, ensureChief, listAgents, readAgent, writeAgent, deleteAgent } = require('../lib/agentParser');
const { listSessions } = require('../lib/sessionReader');
const db = require('../db');
const activity = require('../lib/activityTracker');
const { validateBody, createAgentSchema, updateAgentSchema } = require('../lib/validate');

router.get('/', (req, res) => {
  res.json(listAgents());
});

// SSE stream: sends {agentId, status:'streaming'|'idle'} and live delegated job events.
// On connect, immediately sends a full snapshot so reconnecting clients stay in sync.
router.get('/activity', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Send current state immediately
  res.write(`data: ${JSON.stringify(activity.snapshot())}\n\n`);

  activity.addListener(res);
  req.on('close', () => activity.removeListener(res));
});

router.get('/:id', (req, res) => {
  const agent = readAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(agent);
});

// Provision once on first use. Reopening the chief preserves the user's
// chosen model, profile, memory and chat history.
router.post('/' + CHIEF_ID, validateBody(z.object({ model: z.string().trim().min(1).max(200) })), (req, res) => {
  res.json(ensureChief(chiefProfile(req.body.model)));
});

router.post('/', validateBody(createAgentSchema), (req, res) => {
  try {
    const agent = writeAgent(null, req.body);
    res.status(201).json(agent);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.put('/:id', validateBody(updateAgentSchema), (req, res) => {
  const existing = readAgent(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Agent not found' });
  try {
    const agent = writeAgent(req.params.id, { ...existing, ...req.body });
    res.json(agent);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.delete('/:id', (req, res) => {
  if (req.params.id === CHIEF_ID) return res.status(409).json({ error: 'Chief of Staff is built into the workspace.' });
  const existing = readAgent(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Agent not found' });
  try {
    deleteAgent(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Memory (MEMORY.md) ────────────────────────────────────────────────────────
router.get('/:id/memory', (req, res) => {
  const agent = readAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const memPath = path.join(agent.workspace, 'MEMORY.md');
  const content = fs.existsSync(memPath) ? fs.readFileSync(memPath, 'utf8') : '';
  res.json({ content });
});

router.put('/:id/memory', (req, res) => {
  const agent = readAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const { content } = req.body;
  if (content === undefined) return res.status(400).json({ error: 'content is required' });
  const memPath = path.join(agent.workspace, 'MEMORY.md');
  fs.mkdirSync(path.dirname(memPath), { recursive: true });
  fs.writeFileSync(memPath, content, 'utf8');
  res.json({ success: true });
});

router.delete('/:id/memory', (req, res) => {
  const agent = readAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const memPath = path.join(agent.workspace, 'MEMORY.md');
  if (fs.existsSync(memPath)) fs.unlinkSync(memPath);
  res.json({ success: true });
});

// ── Workday Profile Stats ─────────────────────────────────────────────────────
router.get('/:id/stats', (req, res) => {
  const agent = readAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const id = agent.id;
  const dmSessions = listSessions(id);

  let dmStats = { session_count: 0, input_tokens: 0, output_tokens: 0 };
  try {
    dmStats = db.prepare(`
      SELECT COUNT(*) AS session_count,
             COALESCE(SUM(total_input_tokens), 0) AS input_tokens,
             COALESCE(SUM(total_output_tokens), 0) AS output_tokens
      FROM chat_sessions
      WHERE agent_id = ?
    `).get(id) || dmStats;
  } catch { /* table may not exist in older mocks */ }

  let dmReplies = 0;
  let dmToolCalls = 0;
  let tpsSum = 0;
  let tpsCount = 0;
  try {
    const rows = db.prepare(`
      SELECT content, tool_calls_json, stats_json
      FROM chat_messages
      WHERE agent_id = ? AND role = 'assistant'
    `).all(id);
    for (const r of rows) {
      let hasToolCalls = false;
      if (r.tool_calls_json) {
        try {
          const parsed = JSON.parse(r.tool_calls_json);
          if (Array.isArray(parsed) && parsed.length > 0) {
            dmToolCalls += parsed.length;
            hasToolCalls = true;
          }
        } catch { /* ignore */ }
      }
      // Count final assistant replies — not intermediate tool-calling steps.
      if (!hasToolCalls) dmReplies += 1;
      if (r.stats_json) {
        try {
          const st = JSON.parse(r.stats_json);
          const tps = Number(st?.tps);
          if (Number.isFinite(tps) && tps > 0) { tpsSum += tps; tpsCount += 1; }
        } catch { /* ignore */ }
      }
    }
    if (dmReplies === 0 && rows.length > 0) dmReplies = 1;
  } catch { /* ignore */ }

  let roomReplies = 0;
  let roomToolCalls = 0;
  const memberRooms = [];
  try {
    const rRows = db.prepare(`
      SELECT tool_events_json FROM chat_room_messages
      WHERE agent_id = ? AND role = 'assistant'
    `).all(id);
    roomReplies = rRows.length;
    for (const r of rRows) {
      if (r.tool_events_json) {
        try {
          const parsed = JSON.parse(r.tool_events_json);
          if (Array.isArray(parsed)) roomToolCalls += parsed.length;
        } catch { /* ignore */ }
      }
    }

    const allRooms = db.prepare('SELECT id, name, topic, member_ids FROM chat_rooms ORDER BY updated_at DESC').all();
    for (const rm of allRooms) {
      try {
        const ids = JSON.parse(rm.member_ids || '[]');
        if (Array.isArray(ids) && ids.includes(id)) {
          memberRooms.push({ id: rm.id, name: rm.name, topic: rm.topic || '' });
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }

  let schedulesCount = 0;
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM scheduled_runs WHERE agent_id = ? AND enabled = 1').get(id);
    schedulesCount = row?.n || 0;
  } catch { /* ignore */ }

  const latestSessionMs = dmSessions[0]?.modified_at || null;
  const lastActive = agent.last_active || (latestSessionMs ? new Date(latestSessionMs).toISOString() : null);

  res.json({
    agent_id: id,
    last_active: lastActive,
    total_sessions: Math.max(dmSessions.length, dmStats.session_count || 0),
    total_replies: dmReplies + roomReplies,
    dm_replies: dmReplies,
    room_replies: roomReplies,
    total_tool_calls: dmToolCalls + roomToolCalls,
    total_input_tokens: dmStats.input_tokens || 0,
    total_output_tokens: dmStats.output_tokens || 0,
    avg_tps: tpsCount > 0 ? Math.round((tpsSum / tpsCount) * 10) / 10 : null,
    schedules_count: schedulesCount,
    rooms: memberRooms,
    recent_sessions: dmSessions.slice(0, 6).map(s => ({
      id: s.id,
      title: s.title || s.preview || s.id.slice(0, 8),
      modified_at: s.modified_at,
      user_message_count: s.user_message_count || 0,
    })),
  });
});

module.exports = router;
