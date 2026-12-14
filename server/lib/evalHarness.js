// ── Lightweight Agent Harness Eval & Transcript Replay ────────────────────────
// Deterministic, offline regression suite for Hive's agent execution harness,
// plus an audit/replay analyzer for real SQLite chat transcripts.
//
// Usage:
//   npm run eval
//   npm run eval -- --json
//   npm run eval -- --replay-db [--limit 20]
//   npm run eval -- --replay-session <sessionId>

const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../db');
const { writeAgent, deleteAgent } = require('./agentParser');
const { runAgentLoop } = require('./agentLoop');
const { executeTool } = require('./tools/registry');
const sandbox = require('./sandbox');
const { saveSession } = require('./sessionWriter');
const { getSession } = require('./sessionReader');
const { estimateTokens, stableStringify } = require('./contextManager');

function makeScriptedStream(steps) {
  let idx = 0;
  return async function* scriptedStream(_model, { messages = [] } = {}) {
    const step = steps[idx++];
    const resolved = !step
      ? { text: '(end of script)' }
      : (typeof step === 'function' ? step(messages, idx - 1) : step);

    if (resolved.thinking) {
      yield { type: 'thinking', delta: resolved.thinking, providerMetadata: resolved.providerMetadata || null };
    }
    if (resolved.text) {
      yield { type: 'content', delta: resolved.text };
    }
    for (const call of resolved.toolCalls || []) {
      yield { type: 'tool_call', call };
    }
    const inputTokens = estimateTokens(messages);
    const outputTokens = Math.max(1, Math.ceil((resolved.text || '').length / 4));
    yield {
      type: 'done',
      reason: resolved.finishReason || 'stop',
      stats: resolved.stats || {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
    };
  };
}

// ── Transcript Health Analyzer (Replay / Audit) ───────────────────────────────
// Audits any lossless transcript array ([{ role, content, tool_calls, thinking, ... }])
// for harness anomalies: tool error rates, consecutive duplicate tool calls,
// oversized tool outputs, reasoning preservation, and estimated context pressure.
function analyzeTranscript(transcript = []) {
  const msgs = Array.isArray(transcript) ? transcript : [];
  let userTurns = 0;
  let assistantTurns = 0;
  let toolCalls = 0;
  let toolResults = 0;
  let toolErrors = 0;
  let thinkingTurns = 0;
  let maxToolResultChars = 0;
  let consecutiveDuplicates = 0;
  let lastCallKey = null;

  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') userTurns++;
    if (m.role === 'assistant') {
      assistantTurns++;
      if (m.thinking && String(m.thinking).trim()) thinkingTurns++;
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          toolCalls++;
          const name = tc.function?.name || tc.name || 'unknown';
          const args = tc.function?.arguments ?? tc.arguments ?? {};
          const key = `${name}:${typeof args === 'string' ? args : stableStringify(args)}`;
          if (key === lastCallKey) consecutiveDuplicates++;
          lastCallKey = key;
        }
      }
    }
    if (m.role === 'tool') {
      toolResults++;
      const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
      if (text.length > maxToolResultChars) maxToolResultChars = text.length;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && parsed.error) toolErrors++;
      } catch {
        if (/^\[MCP ERROR\]/i.test(text)) toolErrors++;
      }
    }
  }

  const estimatedTokens = estimateTokens(msgs);
  const errorRate = toolResults > 0 ? Number((toolErrors / toolResults).toFixed(3)) : 0;
  const warnings = [];
  if (consecutiveDuplicates > 0) warnings.push(`${consecutiveDuplicates} consecutive duplicate tool call(s)`);
  if (errorRate > 0.35 && toolResults >= 3) warnings.push(`High tool error rate (${Math.round(errorRate * 100)}%)`);
  if (maxToolResultChars > 30000) warnings.push(`Oversized tool result (${maxToolResultChars} chars)`);
  if (toolCalls !== toolResults && toolCalls > 0) warnings.push(`Tool call/result mismatch (${toolCalls} calls vs ${toolResults} results)`);

  return {
    message_count: msgs.length,
    user_turns: userTurns,
    assistant_turns: assistantTurns,
    thinking_turns: thinkingTurns,
    tool_calls: toolCalls,
    tool_results: toolResults,
    tool_errors: toolErrors,
    tool_error_rate: errorRate,
    consecutive_duplicate_calls: consecutiveDuplicates,
    max_tool_result_chars: maxToolResultChars,
    estimated_tokens: estimatedTokens,
    warnings,
    healthy: warnings.length === 0,
  };
}

// Audit stored SQLite chat sessions (single session or latest N sessions).
function auditStoredSessions({ sessionId = null, limit = 20 } = {}) {
  let rows;
  if (sessionId) {
    rows = db.prepare('SELECT id, agent_id, title, updated_at FROM chat_sessions WHERE id=?').all(sessionId);
  } else {
    rows = db.prepare('SELECT id, agent_id, title, updated_at FROM chat_sessions ORDER BY updated_at DESC LIMIT ?').all(Math.max(1, Number(limit) || 20));
  }
  return rows.map(row => {
    const sess = getSession(row.agent_id, row.id);
    const metrics = analyzeTranscript(sess?.transcript || []);
    return {
      session_id: row.id,
      agent_id: row.agent_id,
      title: row.title || '',
      updated_at: row.updated_at,
      ...metrics,
    };
  });
}

// ── Built-in Deterministic Harness Scenarios ──────────────────────────────────

async function scenarioToolEnforcement() {
  const seenResults = [];
  const tools = [{ function: { name: 'save_memory', description: 'Save memory', parameters: { type: 'object', properties: {} } } }];
  const streamChat = makeScriptedStream([
    {
      toolCalls: [{ id: 'tc-bad', function: { name: 'shell', arguments: { command: 'whoami' } } }],
    },
    { text: 'Understood, I do not have shell access.' },
  ]);

  const res = await runAgentLoop({
    model: 'anthropic/claude-sonnet-4-6',
    messages: [{ role: 'user', content: 'Run whoami' }],
    tools,
    streamChat,
    executeTool: async (name, args, { allowedToolNames }) => {
      const out = await executeTool(name, args, 'eval-agent', null, 0, null, null, null, undefined, null, null, allowedToolNames);
      seenResults.push(out);
      return out;
    },
  });

  const denied = seenResults.some(r => /not enabled for this agent/i.test(String(r?.error || '')));
  return {
    passed: denied && res.text.includes('do not have shell access'),
    detail: denied ? 'Unauthorized shell tool blocked by allowlist' : `Unexpected result: ${JSON.stringify(seenResults)}`,
  };
}

async function scenarioLosslessTranscriptReplay() {
  const agent = writeAgent(null, {
    name: `Eval Replay ${Date.now()}`,
    model: 'anthropic/claude-sonnet-4-6',
    ephemeral: true,
    tools: [],
  });
  const agentId = agent.id;
  const sessionId = `eval-sess-${Date.now()}`;
  const tools = [{ function: { name: 'lookup_fact', description: 'Lookup', parameters: { type: 'object', properties: {} } } }];
  let turn2SawThinkingAndTool = false;

  const turn1 = await runAgentLoop({
    model: 'anthropic/claude-sonnet-4-6',
    messages: [{ role: 'user', content: 'Check service version' }],
    tools,
    streamChat: makeScriptedStream([
      {
        thinking: 'Need to call lookup_fact to verify the version.',
        toolCalls: [{ id: 'tc-1', function: { name: 'lookup_fact', arguments: { key: 'version' } } }],
      },
      { thinking: 'Version confirmed as 2.0.0.', text: 'The service is on version 2.0.0.' },
    ]),
    executeTool: async () => ({ version: '2.0.0' }),
  });

  try {
    saveSession(agentId, sessionId, turn1.messages);
    const loaded = getSession(agentId, sessionId);
    const replayAudit = analyzeTranscript(loaded?.transcript || []);

    const turn2 = await runAgentLoop({
      model: 'anthropic/claude-sonnet-4-6',
      messages: [...(loaded?.transcript || []), { role: 'user', content: 'What version was that again?' }],
      tools,
      streamChat: makeScriptedStream([
        (msgs) => {
          const hasTool = msgs.some(m => m.role === 'tool' && String(m.content).includes('2.0.0'));
          const hasThought = msgs.some(m => m.role === 'assistant' && m.thinking && m.thinking.includes('lookup_fact'));
          turn2SawThinkingAndTool = hasTool && hasThought;
          return { text: 'Still 2.0.0.' };
        },
      ]),
      executeTool: async () => ({}),
    });

    const passed = turn2SawThinkingAndTool && replayAudit.healthy && turn2.text === 'Still 2.0.0.';
    return {
      passed,
      detail: passed
        ? `SQLite round-trip preserved ${loaded.transcript.length} transcript messages (reasoning + tool calls)`
        : `Replay failed (saw=${turn2SawThinkingAndTool}, warnings=${JSON.stringify(replayAudit.warnings)})`,
    };
  } finally {
    try { db.prepare('DELETE FROM chat_sessions WHERE id=?').run(sessionId); } catch { /* ignore */ }
    try { deleteAgent(agentId); } catch { /* ignore */ }
  }
}

async function scenarioContextCompaction() {
  let compactedEvents = 0;
  let capturedFinalPromptTokens = 0;
  const tools = [{ function: { name: 'read_blob', description: 'Read big blob', parameters: { type: 'object', properties: {} } } }];

  const history = [
    { role: 'system', content: 'You are an evaluation agent.' },
    ...Array.from({ length: 14 }, (_, i) => ([
      { role: 'user', content: `Turn ${i}: ` + 'context '.repeat(80) },
      { role: 'assistant', content: `Reply ${i}: ` + 'analysis '.repeat(80) },
    ])).flat(),
    { role: 'user', content: 'Read the large log file and summarize it.' },
  ];

  const streamChat = makeScriptedStream([
    { toolCalls: [{ id: 'tc-big', function: { name: 'read_blob', arguments: { file: 'app.log' } } }] },
    (msgs) => {
      // Compaction summary LLM call or final answer call
      if (msgs[0]?.content?.includes('Summarize the prior conversation')) {
        return { text: 'Summary: 14 prior turns completed; user asked to read app.log.' };
      }
      capturedFinalPromptTokens = estimateTokens(msgs);
      return { text: 'Log summarized within budget.' };
    },
    (msgs) => {
      capturedFinalPromptTokens = estimateTokens(msgs);
      return { text: 'Log summarized within budget.' };
    },
  ]);

  const res = await runAgentLoop({
    model: 'ollama/qwen3:8b',
    messages: history,
    tools,
    contextBudget: 2600,
    maxToolResultChars: 1200,
    streamChat,
    executeTool: async () => ({ content: 'HEAD_START ' + 'x'.repeat(25000) + ' TAIL_END' }),
    onCompacted: () => { compactedEvents++; },
  });

  const toolMsg = res.messages.find(m => m.role === 'tool');
  const truncatedCleanly = Boolean(toolMsg && toolMsg.content.includes('HEAD_START') && toolMsg.content.includes('TAIL_END') && toolMsg.content.length < 2000);
  const passed = compactedEvents > 0 && truncatedCleanly && capturedFinalPromptTokens < 3500;
  return {
    passed,
    detail: passed
      ? `Compacted (${compactedEvents}x) & head+tail truncated oversized result; final prompt ~${capturedFinalPromptTokens} tok`
      : `Compaction check failed (compacted=${compactedEvents}, truncated=${truncatedCleanly}, tokens=${capturedFinalPromptTokens})`,
  };
}

async function scenarioCodingToolsRoundtrip() {
  const agentId = `eval-coding-${Date.now()}`;
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-eval-coding-'));
  sandbox.setAgentRepo(agentId, repo, { writable: true });
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'math.js'), 'function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n', 'utf8');

    const tools = ['glob', 'grep', 'read_file', 'edit_file'].map(name => ({
      function: { name, description: name, parameters: { type: 'object', properties: {} } },
    }));

    const res = await runAgentLoop({
      model: 'openai/gpt-5',
      messages: [{ role: 'user', content: 'Fix the bug in add()' }],
      tools,
      streamChat: makeScriptedStream([
        { toolCalls: [{ id: 'c1', function: { name: 'grep', arguments: { pattern: 'function add' } } }] },
        { toolCalls: [{ id: 'c2', function: { name: 'read_file', arguments: { path: 'src/math.js', start_line: 1, end_line: 10 } } }] },
        { toolCalls: [{ id: 'c3', function: { name: 'edit_file', arguments: { path: 'src/math.js', old_string: 'return a - b;', new_string: 'return a + b;' } } }] },
        { text: 'Fixed add() in src/math.js.' },
      ]),
      executeTool: (name, args, { allowedToolNames }) => executeTool(name, args, agentId, null, 0, null, null, null, undefined, null, null, allowedToolNames),
    });

    const updated = fs.readFileSync(path.join(repo, 'src', 'math.js'), 'utf8');
    const audit = analyzeTranscript(res.messages);
    const passed = updated.includes('return a + b;') && audit.tool_errors === 0 && audit.tool_calls === 3;
    return {
      passed,
      detail: passed ? 'grep → read_file → edit_file applied cleanly with 0 tool errors' : `Unexpected file state: ${updated}`,
    };
  } finally {
    sandbox.setAgentRepo(agentId, null);
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function scenarioDuplicateLoopBreaker() {
  const tools = [{ function: { name: 'ping', description: 'Ping', parameters: { type: 'object', properties: {} } } }];
  let execCount = 0;

  const res = await runAgentLoop({
    model: 'openai/gpt-5',
    messages: [{ role: 'user', content: 'Ping once' }],
    tools,
    maxRounds: 8,
    streamChat: makeScriptedStream([
      { toolCalls: [{ id: 'd1', function: { name: 'ping', arguments: { host: 'a' } } }] },
      { toolCalls: [{ id: 'd2', function: { name: 'ping', arguments: { host: 'a' } } }] },
      { toolCalls: [{ id: 'd3', function: { name: 'ping', arguments: { host: 'a' } } }] },
      { toolCalls: [{ id: 'd4', function: { name: 'ping', arguments: { host: 'a' } } }] },
      { text: 'Stopped retrying ping.' },
    ]),
    executeTool: async () => { execCount++; return { ok: true }; },
  });

  const sawDupBlock = res.messages.some(m => m.role === 'tool' && /Duplicate call detected/i.test(String(m.content || '')));
  const passed = sawDupBlock && execCount < 4 && res.text.includes('Stopped retrying');
  return {
    passed,
    detail: passed ? `Loop breaker stopped repeated calls after ${execCount} executions` : `Loop breaker did not trigger (execCount=${execCount})`,
  };
}

const SCENARIOS = [
  { id: 'tool_enforcement_denial', name: 'Per-agent tool allowlist enforcement', run: scenarioToolEnforcement },
  { id: 'lossless_transcript_replay', name: 'Lossless SQLite transcript + reasoning replay', run: scenarioLosslessTranscriptReplay },
  { id: 'context_compaction_budget', name: 'Context compaction + head/tail tool truncation', run: scenarioContextCompaction },
  { id: 'coding_tools_roundtrip', name: 'Modern coding tools (grep → read_file → edit_file)', run: scenarioCodingToolsRoundtrip },
  { id: 'duplicate_loop_breaker', name: 'Duplicate tool-call doom-loop circuit breaker', run: scenarioDuplicateLoopBreaker },
];

async function runEvalSuite({ filter = null } = {}) {
  const selected = filter
    ? SCENARIOS.filter(s => s.id.includes(filter) || s.name.toLowerCase().includes(filter.toLowerCase()))
    : SCENARIOS;
  const results = [];
  const startedAt = Date.now();

  for (const scenario of selected) {
    const t0 = Date.now();
    try {
      const outcome = await scenario.run();
      results.push({
        id: scenario.id,
        name: scenario.name,
        passed: Boolean(outcome.passed),
        detail: outcome.detail || '',
        duration_ms: Date.now() - t0,
      });
    } catch (err) {
      results.push({
        id: scenario.id,
        name: scenario.name,
        passed: false,
        detail: err?.message || String(err),
        duration_ms: Date.now() - t0,
      });
    }
  }

  const passedCount = results.filter(r => r.passed).length;
  return {
    ok: passedCount === results.length,
    total: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    duration_ms: Date.now() - startedAt,
    results,
  };
}

module.exports = {
  SCENARIOS,
  analyzeTranscript,
  auditStoredSessions,
  runEvalSuite,
};
