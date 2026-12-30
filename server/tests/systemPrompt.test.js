// Tests for the shared system-prompt scaffold (server/lib/systemPrompt.js, #30).
//
// buildSystemPrompt is the single source of truth for the identity + user-prompt +
// memory block that both the WebSocket chat loop (mode 'chat') and the agent
// tool-loop (mode 'agent') prepend to every system prompt. These tests pin the
// exact text each mode produces so the two call sites can't silently drift — they
// assert the identity anchor wording, the mode-specific extras (chat formatting/
// hello line vs the lean agent anchor), and the memory-present/absent branches with
// their differing memory headers.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildSystemPrompt, formatCurrentDate, DEFAULT_USER_PROMPT } = require('../lib/systemPrompt');

describe('buildSystemPrompt — chat mode (WebSocket)', () => {
  it('emits a natural coworker identity anchor with adaptive formatting guidance and no memory when empty', () => {
    const out = buildSystemPrompt(
      { name: 'Nova', persona_role: 'Strategy Analyst', system_prompt: 'Do the thing.' },
      { mode: 'chat', agentId: 'a1', memory: '' },
    );
    assert.equal(
      out,
      'You are Nova, Strategy Analyst, an AI coworker in Hive.\n' +
      'Stay in character as Nova; do not identify yourself as an underlying model or vendor.\n' +
      'Match the user\'s tone and depth: keep casual or brief messages natural and conversational, ' +
      'and use markdown (headers, lists, bold key terms, code blocks) when it genuinely helps structure multi-part, analytical, or technical replies.\n\n' +
      'Do the thing.',
    );
    assert.ok(!out.includes('[Your memory from previous sessions]'));
  });

  it('appends the chat memory block with its "[Your memory from previous sessions]" header when memory is present', () => {
    const out = buildSystemPrompt(
      { name: 'Nova', system_prompt: 'Do the thing.' },
      { mode: 'chat', agentId: 'a1', memory: 'user likes tea' },
    );
    assert.ok(out.endsWith(
      'Do the thing.\n\n---\n[Your memory from previous sessions]\nuser likes tea\n---',
    ), out);
  });

  it('falls back to the default user prompt when system_prompt is missing/whitespace', () => {
    const out = buildSystemPrompt(
      { name: 'Nova', system_prompt: '   ' },
      { mode: 'chat', agentId: 'a1', memory: '' },
    );
    assert.ok(out.endsWith('\n\n' + DEFAULT_USER_PROMPT), out);
    assert.equal(DEFAULT_USER_PROMPT, 'Be helpful, direct, and concise.');
  });

  it('uses agentId for the name when agent.name is absent', () => {
    const out = buildSystemPrompt({}, { mode: 'chat', agentId: 'socket-42', memory: '' });
    assert.ok(out.startsWith('You are socket-42, an AI coworker in Hive.\n'));
  });
});

describe('buildSystemPrompt — agent mode (colony/pipeline)', () => {
  it('emits the lean identity anchor (no conversational guidance) and no memory when empty', () => {
    const out = buildSystemPrompt(
      { name: 'Worker', id: 'w1', system_prompt: 'Ship it.' },
      { mode: 'agent', agentId: 'w1', memory: '' },
    );
    assert.equal(
      out,
      'You are Worker, an AI coworker running in Hive.\n' +
      'Do not identify yourself as any underlying model or company.\n\n' +
      'Ship it.',
    );
    assert.ok(!out.includes('Match the user\'s tone'));
  });

  it('appends the agent memory block with its "[Memory from previous sessions]" header when memory is present', () => {
    const out = buildSystemPrompt(
      { name: 'Worker', id: 'w1', system_prompt: 'Ship it.' },
      { mode: 'agent', agentId: 'w1', memory: 'prefers concise output' },
    );
    assert.ok(out.endsWith(
      'Ship it.\n\n---\n[Memory from previous sessions]\nprefers concise output\n---',
    ), out);
    // The agent header must NOT be the chat "[Your memory...]" variant.
    assert.ok(!out.includes('[Your memory from previous sessions]'));
  });

  it('falls back to the default user prompt and to agent.id for the name', () => {
    const out = buildSystemPrompt({ id: 'w9' }, { mode: 'agent', agentId: 'w9', memory: '' });
    assert.ok(out.startsWith('You are w9, an AI coworker running in Hive.\n'));
    assert.ok(out.endsWith('\n\n' + DEFAULT_USER_PROMPT), out);
  });
});

describe('buildSystemPrompt — per-agent skills injection', () => {
  const db = require('../db');

  it('injects a lean [Skills] manifest (names + descriptions, not full bodies) in both modes, between prompt and memory', () => {
    db.prepare(`INSERT OR REPLACE INTO skills (id, name, description, instructions, templates)
                VALUES ('sk-test', 'Prompt Test Skill', 'Test the prompts.', 'Always test prompts.', '[]')`).run();
    try {
      const agent = { name: 'Nova', system_prompt: 'Ship it.', skills: ['Prompt Test Skill'] };
      for (const mode of ['chat', 'agent']) {
        const out = buildSystemPrompt(agent, { mode, memory: 'remember me' });
        assert.ok(out.includes('[Skills]'), `${mode}: skills header missing`);
        // Manifest lists the name + description and points at load_skill…
        assert.ok(out.includes('- Prompt Test Skill — Test the prompts.'), `${mode}: manifest line missing`);
        assert.ok(out.includes('load_skill'), `${mode}: load_skill hint missing`);
        // …but the full instruction body is NOT baked into the prompt anymore.
        assert.ok(!out.includes('Always test prompts.'), `${mode}: full body must not be injected up-front`);
        assert.ok(out.indexOf('Ship it.') < out.indexOf('[Skills]'), `${mode}: skills must follow the user prompt`);
        assert.ok(out.indexOf('[Skills]') < out.indexOf('remember me'), `${mode}: skills must precede memory`);
      }
    } finally {
      db.prepare("DELETE FROM skills WHERE id='sk-test'").run();
    }
  });

  it('lists unknown skill names as plain bullets and stays silent with no skills', () => {
    const out = buildSystemPrompt(
      { name: 'Nova', system_prompt: 'Go.', skills: ['No Such Skill'] },
      { mode: 'agent', memory: '' },
    );
    assert.ok(out.includes('[Skills]'));
    assert.ok(out.includes('- No Such Skill'));

    const none = buildSystemPrompt({ name: 'Nova', system_prompt: 'Go.' }, { mode: 'agent', memory: '' });
    assert.ok(!none.includes('[Skills]'));
  });
});

describe('buildSystemPrompt — currentDate awareness', () => {
  it('formats a local date with weekday and ISO YYYY-MM-DD', () => {
    const formatted = formatCurrentDate(new Date(2026, 11, 30, 12, 0, 0));
    assert.match(formatted, /December 30, 2026 \(2026-12-30\)/);
  });

  it('injects Today\'s date in both chat and agent modes when currentDate is passed', () => {
    const dateStr = 'Wednesday, December 30, 2026 (2026-12-30)';
    for (const mode of ['chat', 'agent']) {
      const out = buildSystemPrompt(
        { name: 'Nova', system_prompt: 'Help out.' },
        { mode, currentDate: dateStr },
      );
      assert.ok(out.includes(`Today's date is ${dateStr}.`), `${mode}: missing currentDate`);
    }
  });
});
