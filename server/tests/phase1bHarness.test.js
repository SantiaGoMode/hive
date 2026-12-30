const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  stableStringify, resolveContextBudget, truncateToolResult, capInjectedText, compactMessages,
} = require('../lib/contextManager');
const { runAgentLoop } = require('../lib/agentLoop');
const mcpManager = require('../lib/mcpClient');
const { writeAgent, deleteAgent } = require('../lib/agentParser');
const { saveSession } = require('../lib/sessionWriter');
const { getSession } = require('../lib/sessionReader');
const { runChatLoop } = require('../lib/websocket');

describe('Phase 1b — contextManager', () => {
  it('stableStringify produces identical keys regardless of object property order', () => {
    assert.equal(
      stableStringify({ b: 2, a: { z: 1, y: 2 } }),
      stableStringify({ a: { y: 2, z: 1 }, b: 2 }),
    );
  });

  it('resolveContextBudget unlocks frontier cloud windows instead of capping at legacy 8K', () => {
    assert.equal(resolveContextBudget('anthropic/claude-sonnet-4-6', 8192), 200_000);
    assert.equal(resolveContextBudget('openai/gpt-5', 8192), 200_000);
    assert.equal(resolveContextBudget('gemini/gemini-2.5-pro', 8192), 256_000);
    assert.equal(resolveContextBudget('anthropic/claude-sonnet-4-6', 500_000), 500_000);
    assert.equal(resolveContextBudget('ollama/qwen3:8b', 16384), 16384);
  });

  it('truncateToolResult preserves both head and tail (stack traces at end)', () => {
    const huge = 'HEADER_LINE\n' + 'x'.repeat(20_000) + '\nFINAL_STACK_TRACE_ERROR: line 42';
    const out = truncateToolResult(huge, 2000);
    assert.ok(out.length <= 2100);
    assert.ok(out.includes('HEADER_LINE'), 'head preserved');
    assert.ok(out.includes('FINAL_STACK_TRACE_ERROR: line 42'), 'tail preserved');
    assert.match(out, /truncated \d+ chars/i);
  });

  it('capInjectedText keeps the newest tail of oversized memory', () => {
    const mem = 'old line 1\n' + 'a'.repeat(10_000) + '\nlatest preference: dark mode';
    const capped = capInjectedText(mem, 500, 'agent memory');
    assert.ok(capped.includes('latest preference: dark mode'));
    assert.match(capped, /older agent memory truncated/i);
  });

  it('compactMessages performs micro-compaction first and auto-compaction above 80% budget', async () => {
    const bigTool = 'Z'.repeat(3000);
    const msgs = [
      { role: 'system', content: 'You are a coding assistant.' },
      { role: 'user', content: 'Inspect repo' },
      { role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'read_file', arguments: { path: 'a.js' } } }] },
      { role: 'tool', tool_call_id: 't1', name: 'read_file', content: bigTool },
      { role: 'assistant', content: 'Checked a.js' },
      { role: 'user', content: 'Now check b.js' },
      { role: 'assistant', content: '', tool_calls: [{ id: 't2', function: { name: 'read_file', arguments: { path: 'b.js' } } }] },
      { role: 'tool', tool_call_id: 't2', name: 'read_file', content: 'recent output' },
    ];

    // Budget sized so stage-1 micro-compaction brings it under 80%
    const stage1 = await compactMessages(msgs, { budgetTokens: 1000, keepRecent: 4 });
    assert.equal(stage1.compacted, true);
    assert.equal(stage1.stage, 'micro');
    assert.match(stage1.messages[3].content, /compacted prior tool result for "read_file"/);
    assert.equal(stage1.messages[7].content, 'recent output');

    // Tight budget triggers stage-2 auto-compaction with summarizeFn and keeps recent pair intact
    let summarizeCalled = false;
    const stage2 = await compactMessages(msgs, {
      budgetTokens: 120,
      keepRecent: 3,
      summarizeFn: async () => { summarizeCalled = true; return 'Goal: inspect a.js and b.js.'; },
    });
    assert.equal(stage2.compacted, true);
    assert.equal(stage2.stage, 'auto');
    assert.equal(summarizeCalled, true);
    assert.ok(stage2.messages.some(m => String(m.content).includes('<compaction_summary>')));
    // Must not start recent tail with an orphaned tool message
    const summaryIdx = stage2.messages.findIndex(m => String(m.content).includes('<compaction_summary>'));
    assert.notEqual(stage2.messages[summaryIdx + 1]?.role, 'tool');
  });
});

describe('Phase 1b — unified AgentLoop', () => {
  it('catches reordered-key duplicate tool calls via stableStringify', async () => {
    let round = 0;
    const rounds = [
      [{ type: 'tool_call', call: { id: '1', function: { name: 'search', arguments: { a: 1, b: 2 } } } }, { type: 'done', reason: 'tool_calls' }],
      [{ type: 'tool_call', call: { id: '2', function: { name: 'search', arguments: { b: 2, a: 1 } } } }, { type: 'done', reason: 'tool_calls' }],
      [{ type: 'tool_call', call: { id: '3', function: { name: 'search', arguments: { a: 1, b: 2 } } } }, { type: 'done', reason: 'tool_calls' }],
      [{ type: 'content', delta: 'Done after breaker' }, { type: 'done', reason: 'stop' }],
    ];
    let execCount = 0;
    const seenResults = [];
    const out = await runAgentLoop({
      model: 'anthropic/claude-sonnet-4-6',
      messages: [{ role: 'user', content: 'find x' }],
      tools: [{ type: 'function', function: { name: 'search', parameters: { type: 'object' } } }],
      streamChat: () => (async function* () { for (const ev of rounds[round++] || []) yield ev; })(),
      executeTool: async () => { execCount++; return { items: [execCount] }; },
      onToolResult: (_tc, res) => seenResults.push(res),
    });
    assert.equal(execCount, 2, '3rd reordered-key call should be intercepted by duplicate breaker');
    assert.match(seenResults[2].error, /Duplicate call detected/i);
    assert.equal(out.text, 'Done after breaker');
  });

  it('does not corrupt cloud model code output or execute prose JSON tool examples', async () => {
    let execCount = 0;
    const proseWithTokensAndJson = 'Tokenizer marker `<|endoftext|>` example:\n```json\n{"name":"search","arguments":{"q":"test"}}\n```';
    const out = await runAgentLoop({
      model: 'anthropic/claude-sonnet-4-6',
      messages: [{ role: 'user', content: 'explain tokenizers' }],
      tools: [{ type: 'function', function: { name: 'search', parameters: { type: 'object' } } }],
      streamChat: () => (async function* () {
        yield { type: 'content', delta: proseWithTokensAndJson };
        yield { type: 'done', reason: 'stop', stats: { input_tokens: 50, output_tokens: 20, cached_input_tokens: 40 } };
      })(),
      executeTool: async () => { execCount++; return { ok: true }; },
    });
    assert.equal(execCount, 0, 'cloud models must not execute prose JSON blocks');
    assert.equal(out.text, proseWithTokensAndJson, 'cloud models must not have <|endoftext|> stripped');
    assert.equal(out.stats.cached_input_tokens, 40);
  });

  it('runs a graceful tool-disabled synthesis turn when gracefulWrapUp is enabled', async () => {
    let seenToolsPerRound = [];
    const out = await runAgentLoop({
      model: 'openai/gpt-5',
      messages: [{ role: 'user', content: 'work' }],
      tools: [{ type: 'function', function: { name: 'step', parameters: { type: 'object' } } }],
      maxRounds: 1,
      gracefulWrapUp: true,
      streamChat: (_m, { tools }) => {
        seenToolsPerRound.push(tools.length);
        return (async function* () {
          if (tools.length > 0) {
            yield { type: 'tool_call', call: { id: 'c1', function: { name: 'step', arguments: {} } } };
            yield { type: 'done', reason: 'tool_calls' };
          } else {
            yield { type: 'content', delta: 'Partial progress summary.' };
            yield { type: 'done', reason: 'stop' };
          }
        })();
      },
      executeTool: async () => ({ ok: true }),
    });
    assert.deepEqual(seenToolsPerRound, [1, 0]);
    assert.equal(out.text, 'Partial progress summary.');
    assert.equal(out.finishReason, 'max_rounds');
  });
});

describe('Phase 1b — lossless SQLite sessions & hydration', () => {
  it('reconstructs toolEvents and hydrates prior tool outputs on resumed chat turns', async () => {
    const agent = writeAgent(null, { name: 'Hydrate Tester', model: 'anthropic/claude-sonnet-4-6' });
    try {
      saveSession(agent.id, 'hydrate-1', [
        { role: 'user', content: 'load my skill', timestamp: 1000 },
        {
          role: 'assistant',
          content: '',
          thinking: 'Loading review skill',
          tool_calls: [{ id: 'tc1', function: { name: 'load_skill', arguments: { name: 'code_review' } } }],
          timestamp: 1001,
        },
        { role: 'tool', tool_call_id: 'tc1', name: 'load_skill', content: '{"body":"CHECKLIST_STEP_1"}', timestamp: 1002 },
        { role: 'assistant', content: 'Skill loaded!', timestamp: 1003 },
      ]);

      const loaded = getSession(agent.id, 'hydrate-1');
      assert.equal(loaded.transcript.length, 4);
      assert.equal(loaded.messages[1].toolEvents[0].name, 'load_skill');
      assert.deepEqual(loaded.messages[1].toolEvents[0].result, { body: 'CHECKLIST_STEP_1' });

      // Resuming the session in runChatLoop hydrates the prior tool output into model context
      let sentMessages = null;
      const ws = { OPEN: 1, readyState: 1, sent: [], send(s) { this.sent.push(JSON.parse(s)); } };
      await runChatLoop(ws, agent.id, [
        { role: 'user', content: 'load my skill' },
        { role: 'assistant', content: 'Skill loaded!' },
        { role: 'user', content: 'now apply it' },
      ], 'anthropic/claude-sonnet-4-6', 'hydrate-1', {
        streamChat: (_m, { messages }) => {
          sentMessages = messages;
          return (async function* () {
            yield { type: 'content', delta: 'Applying CHECKLIST_STEP_1.' };
            yield { type: 'done', reason: 'stop' };
          })();
        },
      });
      assert.ok(
        sentMessages.some(m => m.role === 'tool' && String(m.content).includes('CHECKLIST_STEP_1')),
        'resumed chat turn must retain prior loaded skill / tool outputs from SQLite transcript',
      );

      // Legacy JSONL fallback still works if a file exists without a SQLite row
      const legacyDir = path.join(agent.workspace, 'sessions');
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(path.join(legacyDir, 'legacy-sess.jsonl'), '{"role":"user","content":"from jsonl","timestamp":555}\n');
      const legacy = getSession(agent.id, 'legacy-sess');
      assert.equal(legacy.messages[0].content, 'from jsonl');
    } finally {
      deleteAgent(agent.id);
    }
  });
});

describe('Phase 1b — SDK MCP client helpers & Steward tool pruning', () => {
  it('extractContent marks errors and truncates huge payloads with head+tail', () => {
    const out = mcpManager._test.extractContent({
      isError: true,
      content: [{ type: 'text', text: 'START ' + 'z'.repeat(15_000) + ' END_REASON' }],
    });
    assert.ok(out.startsWith('[MCP ERROR] START '));
    assert.ok(out.includes('END_REASON'));
  });

  it('buildHttpHeaders resolves env: references for remote MCP auth', () => {
    process.env.TEST_MCP_REMOTE_TOKEN = 'Bearer tok_123';
    try {
      const headers = mcpManager._test.buildHttpHeaders({ Authorization: 'env:TEST_MCP_REMOTE_TOKEN' });
      assert.deepEqual(headers, { Authorization: 'Bearer tok_123' });
    } finally {
      delete process.env.TEST_MCP_REMOTE_TOKEN;
    }
  });

  it('stewardToolGroups excludes colony-only groups that always fail outside a colony', () => {
    const steward = require('../lib/discord/steward');
    const groups = steward.stewardToolGroups();
    assert.equal(groups.includes('colony_tools'), false);
    assert.equal(groups.includes('protocol'), false);
    assert.equal(groups.includes('github'), false);
    assert.equal(groups.includes('skills'), true);
    assert.equal(groups.includes('hive_admin'), true);
  });
});

describe('AgentLoop — runaway thinking loop circuit breaker & automatic recovery', () => {
  const { detectThinkingLoop } = require('../lib/agentLoop');

  it('detects repeated verbatim thinking blocks and ignores normal reasoning', () => {
    const normal = 'First let me analyze the user question about sci-fi world-building. Next I should compare exploration versus societal aftermath and draft a concise reply.';
    assert.equal(detectThinkingLoop(normal, { maxChars: 12_000 }), null);

    const repeatedDraft = '*Wait*, I will add a small note about how a sequel is a sign of a successful story. *Final Polish*: # World-Building and Expansion. It sounds like you found the balance of the film just right and want to see Rocky homeworld. ';
    const looping = 'Initial thoughts. '.repeat(30) + repeatedDraft.repeat(4);
    const hit = detectThinkingLoop(looping, { maxChars: 12_000 });
    assert.deepEqual(hit, { looped: true, reason: 'repeated_block' });
  });

  it('interrupts a streaming thinking loop and recovers cleanly with reasoning disabled', async () => {
    const seenOptions = [];
    let calls = 0;
    const repeatedDraft = '*Wait*, let me re-polish the exact same paragraph about the sequel and Rocky homeworld biological context and visual spectacle. ';
    const out = await runAgentLoop({
      model: 'gemma4:26b-mlx',
      messages: [
        { role: 'system', content: 'You are Henrik.' },
        { role: 'user', content: 'I would have loved to see the alien planet more.' },
      ],
      tools: [],
      options: { temperature: 0.4, num_predict: 4096, reasoning: true },
      streamChat: (_model, { options }) => {
        calls++;
        seenOptions.push(options);
        return (async function* () {
          if (calls === 1) {
            yield { type: 'thinking', delta: 'Initial outline. '.repeat(40) };
            for (let i = 0; i < 10; i++) {
              yield { type: 'thinking', delta: repeatedDraft };
            }
            yield { type: 'done', reason: 'length' };
          } else {
            yield { type: 'content', delta: 'Seeing Erid up close would be a fantastic sequel hook.' };
            yield { type: 'done', reason: 'stop', stats: { output_tokens: 14, tps: 50 } };
          }
        })();
      },
      executeTool: async () => ({}),
    });

    assert.equal(calls, 2);
    assert.equal(seenOptions[0].reasoning, true);
    assert.equal(seenOptions[1].reasoning, false);
    assert.equal(out.text, 'Seeing Erid up close would be a fantastic sequel hook.');
    assert.match(out.thinking, /Reasoning loop interrupted/);
  });

  it('recovers automatically when reasoning hits max_tokens (finishReason=length) with empty content', async () => {
    let calls = 0;
    const out = await runAgentLoop({
      model: 'gemma4:26b-mlx',
      messages: [
        { role: 'system', content: 'You are Henrik.' },
        { role: 'user', content: 'Summarize in one sentence.' },
      ],
      tools: [],
      options: { temperature: 0.4, num_predict: 512, reasoning: true },
      streamChat: () => {
        calls++;
        return (async function* () {
          if (calls === 1) {
            yield { type: 'thinking', delta: 'Thinking deeply about every angle...' };
            yield { type: 'done', reason: 'length', stats: { output_tokens: 512, tps: 45 } };
          } else {
            yield { type: 'content', delta: 'Direct one-sentence summary.' };
            yield { type: 'done', reason: 'stop', stats: { output_tokens: 8, tps: 60 } };
          }
        })();
      },
      executeTool: async () => ({}),
    });

    assert.equal(calls, 2);
    assert.equal(out.text, 'Direct one-sentence summary.');
    assert.equal(out.finishReason, 'stop');
  });
});
