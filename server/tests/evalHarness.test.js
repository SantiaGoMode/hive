const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { writeAgent, deleteAgent } = require('../lib/agentParser');
const { saveSession } = require('../lib/sessionWriter');
const { runEvalSuite, analyzeTranscript, auditStoredSessions } = require('../lib/evalHarness');

describe('Phase 4 — Agent harness eval & transcript replay', () => {
  it('passes all built-in deterministic harness evaluation scenarios', async () => {
    const report = await runEvalSuite();
    assert.equal(report.ok, true, JSON.stringify(report.results, null, 2));
    assert.equal(report.passed, report.total);
    assert.ok(report.total >= 5);
  });

  it('analyzes transcripts for duplicate loops, tool error rates, and oversized results', () => {
    const unhealthy = analyzeTranscript([
      { role: 'user', content: 'Run check' },
      { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'shell', arguments: { command: 'ls' } } }] },
      { role: 'tool', tool_call_id: '1', content: JSON.stringify({ error: 'failed 1' }) },
      { role: 'assistant', content: '', tool_calls: [{ id: '2', function: { name: 'shell', arguments: { command: 'ls' } } }] },
      { role: 'tool', tool_call_id: '2', content: JSON.stringify({ error: 'failed 2' }) },
      { role: 'assistant', content: '', tool_calls: [{ id: '3', function: { name: 'read_file', arguments: { path: 'x' } } }] },
      { role: 'tool', tool_call_id: '3', content: 'a'.repeat(35000) },
    ]);

    assert.equal(unhealthy.healthy, false);
    assert.equal(unhealthy.consecutive_duplicate_calls, 1);
    assert.equal(unhealthy.tool_errors, 2);
    assert.ok(unhealthy.warnings.some(w => /duplicate tool call/i.test(w)));
    assert.ok(unhealthy.warnings.some(w => /High tool error rate/i.test(w)));
    assert.ok(unhealthy.warnings.some(w => /Oversized tool result/i.test(w)));
  });

  it('audits stored SQLite chat sessions via auditStoredSessions', () => {
    const agent = writeAgent(null, { name: `Eval Audit ${Date.now()}`, model: 'ollama/qwen3:8b', ephemeral: true, tools: [] });
    const agentId = agent.id;
    const sessionId = `eval-audit-sess-${Date.now()}`;
    saveSession(agentId, sessionId, [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!', thinking: 'Simple greeting.' },
    ]);
    try {
      const audits = auditStoredSessions({ sessionId });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].session_id, sessionId);
      assert.equal(audits[0].healthy, true);
      assert.equal(audits[0].thinking_turns, 1);
    } finally {
      try { db.prepare('DELETE FROM chat_sessions WHERE id=?').run(sessionId); } catch {}
      try { deleteAgent(agentId); } catch {}
    }
  });
});
