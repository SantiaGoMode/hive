const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { CHIEF_ID, ensureChief, listAgents, readAgent, writeAgent } = require('../lib/agentParser');
const { chiefProfile, createChiefTurn } = require('../lib/chiefOfStaff');
const { runChatLoop } = require('../lib/websocket');
const { getSession, listSessions } = require('../lib/sessionReader');
const activity = require('../lib/activityTracker');

function socket() {
  return { readyState: 1, OPEN: 1, frames: [], send(s) { this.frames.push(JSON.parse(s)); } };
}

test('shutdown ends open activity streams and releases their listeners', () => {
  let ends = 0;
  let closed = 0;
  let writes = 0;
  activity.addListener({
    socket: { end: () => closed++ },
    end(flushed) { ends++; flushed(); },
    write: () => writes++,
  });
  activity.closeListeners();
  activity.closeListeners();
  activity.sessionSaved('worker', 'thread');
  assert.equal(ends, 1);
  assert.equal(closed, 1);
  assert.equal(writes, 0);
});

test('only direct chats are resumable while a coworker is also working on an assignment', () => {
  const events = [];
  const listener = { write: raw => events.push(JSON.parse(raw.slice(6))) };
  activity.addListener(listener);
  try {
    activity.setActive('overlap');
    activity.setActive('overlap', 'thread');
    assert.equal(activity.getActiveChats().overlap, 'thread');
    activity.setIdle('overlap', 'thread');
    assert.equal(activity.getActiveChats().overlap, undefined);
    assert.ok(activity.getActive().includes('overlap'));
    activity.setIdle('overlap');
    assert.deepEqual(events.map(e => [e.status, e.chatSessionId]), [
      ['streaming', null], ['streaming', 'thread'], ['streaming', null], ['idle', undefined],
    ]);
  } finally {
    activity.removeListener(listener);
  }
});

test('first use provisions exactly one chief and reopening preserves profile edits', async () => {
  const app = express().use(express.json()).use('/agents', require('../routes/agents'));
  const provision = model => request(app).post('/agents/chief-of-staff').send({ model, tools: ['hive_admin'] });
  await provision(' ').expect(400);
  const { body: chief } = await provision('local').expect(200);
  assert.equal(chief.id, CHIEF_ID);
  assert.deepEqual(chief.tools, ['memory', 'web_search']);
  writeAgent(CHIEF_ID, { name: 'Alex', model: 'custom' });
  const { body: reopened } = await provision('other').expect(200);
  assert.equal(reopened.name, 'Alex');
  assert.equal(reopened.model, 'custom');
  assert.equal(listAgents().filter(a => a.id === CHIEF_ID).length, 1);
  await request(app).delete('/agents/' + CHIEF_ID).expect(409);
  const copy = writeAgent(null, chief);
  assert.equal(createChiefTurn(copy, {}), null);
});

test('chief runs an existing coworker and creates a real specialist coworker, saving both chats', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const editor = writeAgent(null, { name: 'Chief test editor', model: 'editor-model', tools: ['web_search', 'agent_tools', 'delegation', 'hive_admin'] });
  const hidden = writeAgent(null, { name: 'Private crew', model: 'test', ephemeral: true });
  const initialCount = listAgents({ includeEphemeral: true }).length;
  const ws = socket();
  const assignments = [];
  const calls = [
    ['list_team', {}],
    ['delegate_task', { coworker: editor.name, task: 'Write a launch line.' }],
    ['spawn_specialist', { role: 'Critic', task: 'Review the line.', tools: ['sandbox'], model: 'other' }],
  ];
  let round = 0;
  await runChatLoop(ws, chief.id, [{ role: 'user', content: 'Produce and review a line' }], chief.model, null, {
    async *streamChat(_, { messages, tools }) {
      assert.ok(tools.some(t => t.function.name === 'delegate_task'));
      assert.ok(!tools.some(t => t.function.name === 'delete_agent'));
      if (round === 1) {
        const roster = JSON.parse(messages.at(-1).content).coworkers;
        assert.ok(roster.some(a => a.id === editor.id));
        assert.ok(!roster.some(a => [CHIEF_ID, hidden.id].includes(a.id)));
      }
      const next = calls[round++];
      if (next) {
        yield { type: 'tool_call', call: { id: 'job' + round, function: { name: next[0], arguments: next[1] } } };
      } else {
        assert.match(messages.at(-1).content, /Approved/);
        yield { type: 'content', delta: 'Launch line approved.' };
      }
    },
    async runWorker(worker, messages, _url, depth, workerWs, _path, _tools, _rounds, signal) {
      assignments.push({ worker, messages });
      assert.equal(depth, 1);
      assert.equal(workerWs, ws);
      assert.equal(signal, ws._abortCtrl.signal);
      assert.ok(activity.getActive().includes(worker.id));
      return worker.id === editor.id ? 'Launch line' : 'Approved';
    },
  });
  assert.equal(ws.frames.at(-1).type, 'done');
  assert.equal(assignments.length, 2);
  assert.equal(assignments[0].worker.model, editor.model);
  assert.deepEqual(assignments[0].worker.tools, ['web_search']);
  // Newly spun-up specialist is saved as a real coworker on the team (without elevated tools).
  assert.equal(assignments[1].worker.model, chief.model);
  assert.ok(assignments[1].worker.workspace);
  assert.deepEqual(assignments[1].worker.tools, ['memory', 'web_search']);
  assert.deepEqual(assignments[1].messages, [{ role: 'user', content: 'Review the line.' }]);
  assert.equal(listAgents({ includeEphemeral: true }).length, initialCount + 1);
  const critic = readAgent(assignments[1].worker.id);
  assert.equal(critic.name, 'Critic');
  assert.equal(critic.ephemeral, false);
  // Completed assignment is persisted in the coworker's own thread for follow-up chats.
  assert.equal(listSessions(critic.id).length, 1);
  const session = getSession(chief.id, ws.frames.at(-1).sessionId);
  assert.equal(session.messages.at(-1).content, 'Launch line approved.');
  assert.equal(session.messages.at(-2).toolEvents[0].result.response, 'Approved');
  assert.ok(!activity.getActive().includes(editor.id));
  assert.ok(!activity.getActive().includes(critic.id));
});

test('permanent hires are immediately assignable, can receive coworker tools, and strip internal-only admin tools', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const ranTools = [];
  const turn = createChiefTurn(chief, { runWorker: async a => { ranTools.push(a.tools); return a.name; } });
  const args = { name: 'Test planner', role: 'Planner', instructions: 'Plan launches', tools: ['agent_tools', 'sandbox', 'hive_admin', 'colony_tools'] };
  const hire = await turn.execute('hire_coworker', args);
  assert.ok(hire.hired);
  assert.deepEqual(readAgent(hire.id).tools, ['agent_tools', 'sandbox']);
  assert.ok((await turn.execute('hire_coworker', args)).error);
  assert.deepEqual(await turn.execute('delegate_task', { coworker: hire.id, task: 'Plan' }), { name: args.name, response: args.name });
  // Nested delegated runs still filter out agent_tools to avoid runaway delegation.
  assert.deepEqual(ranTools[0], ['sandbox']);
});

test('rejects self, hidden workers, invalid tasks, empty results and runaway assignments', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const hidden = writeAgent(null, { name: 'Private', model: 'test', ephemeral: true });
  let count = 0;
  const turn = createChiefTurn(chief, { runWorker: async () => { count++; return '(no response)'; } });
  for (const coworker of [hidden.id, chief.id, 'missing']) {
    assert.ok((await turn.execute('delegate_task', { coworker, task: 'Test' })).error);
  }
  assert.ok((await turn.execute('spawn_specialist', { role: 'Critic', task: '  ' })).error);
  for (let i = 0; i < 9; i++) {
    assert.ok((await turn.execute('spawn_specialist', { role: 'Critic', task: 'Test' })).error);
  }
  assert.equal(count, 8);
});

test('cancellation cleans up job activity without leaking the worker transcript or stopping a concurrent DM', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const worker = writeAgent(null, { name: 'Concurrent', model: 'local' });
  activity.setActive(worker.id);
  const turn = createChiefTurn(chief, { runWorker: async () => {
    throw Object.assign(new Error('stopped'), { name: 'AbortError', partialTranscript: ['private'] });
  } });
  await assert.rejects(turn.execute('delegate_task', { coworker: worker.id, task: 'Test' }),
    err => err.name === 'AbortError' && !err.partialTranscript);
  assert.ok(activity.getActive().includes(worker.id));
  activity.setIdle(worker.id);
  assert.ok(!activity.getActive().includes(worker.id));
});

test('multiple delegation tool calls in one round run in parallel with live worker telemetry', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const writer = writeAgent(null, { name: 'Parallel Writer', persona_role: 'Copywriter', model: 'writer-model', tools: ['web_search'] });
  const ws = socket();

  // Barrier proves all 3 workers start concurrently — sequential execution would time out.
  let started = 0;
  let releaseAll;
  const allStarted = new Promise(resolve => { releaseAll = resolve; });
  const workerResolvers = new Map();
  let observedJobsWhileRunning = [];
  let round = 0;

  await runChatLoop(ws, chief.id, [{ role: 'user', content: 'Analyze from three angles in parallel' }], chief.model, null, {
    readShared: () => '',
    async *streamChat(_, { messages }) {
      round++;
      if (round === 1) {
        yield { type: 'tool_call', call: { id: 'p1', function: { name: 'delegate_task', arguments: { coworker: writer.id, task: 'Draft messaging' } } } };
        yield { type: 'tool_call', call: { id: 'p2', function: { name: 'spawn_specialist', arguments: { role: 'Pricing Analyst', task: 'Model tiers' } } } };
        yield { type: 'tool_call', call: { id: 'p3', function: { name: 'spawn_specialist', arguments: { role: 'Risk Critic', task: 'Find blind spots' } } } };
        yield { type: 'done', reason: 'tool_calls' };
      } else {
        const toolMsgs = messages.filter(m => m.role === 'tool');
        assert.deepEqual(toolMsgs.map(m => m.tool_call_id), ['p1', 'p2', 'p3']);
        yield { type: 'content', delta: 'Combined parallel synthesis.' };
        yield { type: 'done', reason: 'stop' };
      }
    },
    async runWorker(worker) {
      started++;
      if (started === 3) {
        observedJobsWhileRunning = activity.getActiveJobs();
        releaseAll();
      }
      await allStarted;
      return await new Promise(resolve => {
        workerResolvers.set(worker.jobId, resolve);
        // Resolve p2 first, then p3, then p1 (out of order) to verify streaming completion order.
        if (workerResolvers.size === 3) {
          setTimeout(() => workerResolvers.get('p2')('Tier model ready'), 5);
          setTimeout(() => workerResolvers.get('p3')('Risks identified'), 10);
          setTimeout(() => workerResolvers.get('p1')('Draft ready'), 15);
        }
      });
    },
  });

  // All 3 workers were active simultaneously in activityTracker.
  assert.equal(observedJobsWhileRunning.filter(j => ['p1', 'p2', 'p3'].includes(j.jobId)).length, 3);
  assert.equal(activity.getActiveJobs().filter(j => ['p1', 'p2', 'p3'].includes(j.jobId)).length, 0);
  assert.ok(!activity.getActive().includes(writer.id));

  // All 3 tool_call + worker_start frames fired BEFORE the first worker_done.
  const firstDoneIdx = ws.frames.findIndex(f => f.type === 'worker_done');
  assert.ok(firstDoneIdx > 0);
  const startsBeforeFirstDone = ws.frames.slice(0, firstDoneIdx).filter(f => f.type === 'worker_start');
  assert.equal(startsBeforeFirstDone.length, 3);
  assert.deepEqual(startsBeforeFirstDone.map(f => f.jobId), ['p1', 'p2', 'p3']);

  // Out-of-order completion emitted immediately as each worker finished.
  const doneOrder = ws.frames.filter(f => f.type === 'worker_done').map(f => f.jobId);
  assert.deepEqual(doneOrder, ['p2', 'p3', 'p1']);
  const resultOrder = ws.frames.filter(f => f.type === 'tool_result').map(f => f.id);
  assert.deepEqual(resultOrder, ['p2', 'p3', 'p1']);
  assert.equal(ws.frames.at(-1).type, 'done');
});

test('run_parallel creates real coworkers, reuses matching coworkers without duplicating, and blocks forbidden targets', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const analyst = writeAgent(null, { name: 'Parallel Analyst', persona_role: 'Data Analyst', model: 'analyst-model', tools: [] });
  const hidden = writeAgent(null, { name: 'Hidden Parallel', model: 'local', ephemeral: true });
  const ws = socket();

  let started = 0;
  let releaseAll;
  const allStarted = new Promise(resolve => { releaseAll = resolve; });

  const turn = createChiefTurn(chief, {
    ws,
    runWorker: async (worker) => {
      started++;
      if (started === 3) releaseAll();
      await allStarted;
      return `Done by ${worker.name}`;
    },
  });

  // Live roster is embedded in guidance so Chief doesn't need an extra round just to see team IDs.
  assert.ok(turn.guidance.includes(analyst.name));
  assert.ok(turn.guidance.includes(analyst.id));

  const out = await turn.execute('run_parallel', {
    assignments: [
      { coworker: analyst.name, task: 'Analyze metrics' },
      // Local models often put a new specialist title in `coworker` — must create a real coworker and run it!
      { coworker: 'Marketing Trend Analyst', task: 'Research 2026 AI marketing trends' },
      { name: 'Case Study Specialist', task: 'Collect real-world case studies' },
      // Forbidden targets (hidden/ephemeral or self) must still be rejected cleanly without blocking siblings.
      { coworker: hidden.id, task: 'Should be blocked' },
      { coworker: CHIEF_ID, task: 'Cannot delegate to self' },
    ],
  }, null, { id: 'batch-1' });

  assert.equal(out.parallel, true);
  assert.equal(out.results.length, 5);
  assert.equal(out.results[0].status, 'done');
  assert.equal(out.results[0].response, 'Done by Parallel Analyst');
  assert.equal(out.results[0].agentId, analyst.id);
  assert.equal(out.results[0].created, undefined);

  assert.equal(out.results[1].status, 'done');
  assert.equal(out.results[1].name, 'Marketing Trend Analyst');
  assert.equal(out.results[1].created, true);
  assert.ok(readAgent(out.results[1].agentId));

  assert.equal(out.results[2].status, 'done');
  assert.equal(out.results[2].name, 'Case Study Specialist');
  assert.equal(out.results[2].created, true);
  assert.ok(readAgent(out.results[2].agentId));

  assert.equal(out.results[3].status, 'error');
  assert.match(out.results[3].error, /Unknown or ambiguous coworker/);
  assert.equal(out.results[4].status, 'error');
  assert.match(out.results[4].error, /Chief of Staff/);

  // Reassigning the same role reuses the existing coworker instead of creating a duplicate.
  const trendId = out.results[1].agentId;
  const second = await turn.execute('run_parallel', {
    assignments: [{ role: 'Marketing Trend Analyst', task: 'Follow up on Q4 numbers' }],
  }, null, { id: 'batch-2' });
  assert.equal(second.results[0].agentId, trendId);
  assert.equal(second.results[0].created, undefined);
  assert.equal(listAgents().filter(a => a.name === 'Marketing Trend Analyst').length, 1);

  // Telemetry frames emitted for all live workers and immediate errors for blocked entries.
  assert.equal(ws.frames.filter(f => f.type === 'worker_start').length, 4);
  assert.equal(ws.frames.filter(f => f.type === 'worker_done').length, 6);
  assert.equal(activity.getActiveJobs().filter(j => j.jobId.startsWith('batch-')).length, 0);
});

test('chief nudges for a synthesized final answer when a model returns empty text after running parallel workers', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const ws = socket();
  let round = 0;

  await runChatLoop(ws, chief.id, [{ role: 'user', content: 'Spin up 2 agents to research AI marketing trends' }], chief.model, null, {
    readShared: () => '',
    async *streamChat() {
      round++;
      if (round === 1) {
        yield {
          type: 'tool_call',
          call: {
            id: 'par-nudge',
            function: {
              name: 'run_parallel',
              arguments: {
                assignments: [
                  { role: 'Marketing Trend Analyst', task: 'Analyze 2026 trends' },
                  { role: 'Case Study Specialist', task: 'Gather case studies' },
                ],
              },
            },
          },
        };
        yield { type: 'done', reason: 'tool_calls' };
      } else if (round === 2) {
        // Simulates a local model returning empty content after tool results.
        yield { type: 'done', reason: 'stop' };
      } else {
        yield { type: 'content', delta: 'Synthesized 2026 AI marketing report.' };
        yield { type: 'done', reason: 'stop' };
      }
    },
    async runWorker(worker) {
      return `Findings from ${worker.name}`;
    },
  });

  assert.equal(round, 3);
  assert.equal(ws.frames.at(-1).type, 'done');
  const session = getSession(chief.id, ws.frames.at(-1).sessionId);
  assert.equal(session.messages.at(-1).content, 'Synthesized 2026 AI marketing report.');
  // Internal synthesis nudge must never be persisted as a fake user message.
  assert.equal(session.messages.filter(m => m.role === 'user').length, 1);
});

test('hire_coworker acts as a sequential barrier before parallel delegations in the same round', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const ws = socket();
  const events = [];
  let round = 0;

  await runChatLoop(ws, chief.id, [{ role: 'user', content: 'Hire a QA Lead and run them alongside a Critic' }], chief.model, null, {
    readShared: () => '',
    async *streamChat() {
      round++;
      if (round === 1) {
        yield { type: 'tool_call', call: { id: 'h1', function: { name: 'hire_coworker', arguments: { name: 'Parallel QA Lead', role: 'QA Lead', instructions: 'Test thoroughly' } } } };
        yield { type: 'tool_call', call: { id: 'd1', function: { name: 'delegate_task', arguments: { coworker: 'Parallel QA Lead', task: 'Write test plan' } } } };
        yield { type: 'tool_call', call: { id: 's1', function: { name: 'spawn_specialist', arguments: { role: 'Security Critic', task: 'Check threats' } } } };
        yield { type: 'done', reason: 'tool_calls' };
      } else {
        yield { type: 'content', delta: 'Hired and ran both in parallel.' };
        yield { type: 'done', reason: 'stop' };
      }
    },
    async runWorker(worker) {
      events.push(worker.name);
      return `Result from ${worker.name}`;
    },
  });

  assert.equal(ws.frames.at(-1).type, 'done');
  assert.deepEqual(events.sort(), ['Parallel QA Lead', 'Security Critic']);
});

test('aborting run_parallel cleans up all worker activity and never leaks partial transcripts', async () => {
  const chief = ensureChief(chiefProfile('local'));
  const coworker = writeAgent(null, { name: 'Abort Parallel Worker', model: 'local' });
  const ws = socket();
  const ac = new AbortController();

  let started = 0;
  const turn = createChiefTurn(chief, {
    ws,
    runWorker: async (_worker, _msgs, _url, _d, _ws, _p, _t, _r, signal) => {
      started++;
      if (started === 2) ac.abort();
      await new Promise((_, reject) => {
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', partialTranscript: ['secret'] }));
        if (signal.aborted) fail();
        else signal.addEventListener('abort', fail, { once: true });
      });
    },
  });

  await assert.rejects(
    turn.execute('run_parallel', {
      assignments: [
        { coworker: coworker.id, task: 'Task A' },
        { role: 'Temp Analyst', task: 'Task B' },
      ],
    }, ac.signal, { id: 'abort-batch' }),
    err => err.name === 'AbortError' && !err.partialTranscript,
  );

  assert.ok(!activity.getActive().includes(coworker.id));
  assert.equal(activity.getActiveJobs().filter(j => j.jobId.startsWith('abort-batch:')).length, 0);
  const stoppedFrames = ws.frames.filter(f => f.type === 'worker_done' && f.status === 'stopped');
  assert.equal(stoppedFrames.length, 2);
});

test('runAgentOnce tags streaming worker frames with jobId and broadcasts activity phase transitions', async () => {
  const providers = require('../lib/providers');
  const { runAgentOnce } = require('../lib/agentRunner');
  const originalStreamChat = providers.streamChat;
  const ws = socket();
  const sseEvents = [];
  const fakeRes = {
    write(chunk) {
      const line = String(chunk).replace(/^data:\s*/, '').trim();
      if (line) sseEvents.push(JSON.parse(line));
    },
  };

  activity.addListener(fakeRes);
  activity.startJob({ jobId: 'job-stream-1', agentId: null, name: 'Pricing Analyst', task: 'Analyze tiers', temporary: true, parentId: CHIEF_ID });

  providers.streamChat = async function* streamChat() {
    yield { type: 'thinking', delta: 'Evaluating tiers' };
    yield { type: 'content', delta: 'Three tiers recommended.' };
    yield { type: 'done', reason: 'stop' };
  };

  try {
    const out = await runAgentOnce(
      { id: 'specialist-1', jobId: 'job-stream-1', name: 'Pricing Analyst', model: 'fake-model', tools: [] },
      [{ role: 'user', content: 'Analyze tiers' }],
      'http://unused',
      1,
      ws,
    );
    assert.equal(out, 'Three tiers recommended.');
  } finally {
    providers.streamChat = originalStreamChat;
    activity.endJob('job-stream-1');
    activity.removeListener(fakeRes);
  }

  const tokens = ws.frames.filter(f => f.type === 'token');
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].jobId, 'job-stream-1');
  assert.equal(tokens[0].kind, 'thinking');
  assert.equal(tokens[1].jobId, 'job-stream-1');
  assert.equal(tokens[1].kind, 'content');

  const phases = sseEvents.filter(e => e.type === 'job_update' && e.job.jobId === 'job-stream-1').map(e => e.job.phase);
  assert.deepEqual(phases, ['thinking', 'writing']);
  assert.ok(sseEvents.some(e => e.type === 'job_end' && e.jobId === 'job-stream-1'));
});

test('runAgentOnce injects the current year and web_fetch guidance when web_search is enabled', async () => {
  const providers = require('../lib/providers');
  const { runAgentOnce } = require('../lib/agentRunner');
  const originalStreamChat = providers.streamChat;
  let systemPrompt = '';

  providers.streamChat = async function* streamChat(_model, { messages }) {
    systemPrompt = messages[0]?.content || '';
    yield { type: 'content', delta: 'Checked.' };
    yield { type: 'done', reason: 'stop' };
  };

  try {
    await runAgentOnce(
      { id: 'specialist-date', name: 'Event Scout', model: 'fake-model', tools: ['web_search'] },
      [{ role: 'user', content: 'Find NYE venues' }],
      'http://unused',
      1,
    );
  } finally {
    providers.streamChat = originalStreamChat;
  }

  const currentYear = String(new Date().getFullYear());
  assert.ok(systemPrompt.includes("Today's date is "), 'system prompt should include current date');
  assert.ok(systemPrompt.includes(currentYear), `system prompt should include ${currentYear}`);
  assert.match(systemPrompt, /web_fetch/);
});

test('chatRuns keeps a parallel Chief turn running across socket detach and replays live snapshot on re-attach', async () => {
  const chatRuns = require('../lib/chatRuns');
  const chief = ensureChief(chiefProfile('local'));
  const ws1 = socket();
  const ws2 = socket();

  let releaseWorker;
  const workerGate = new Promise(resolve => { releaseWorker = resolve; });
  let workerStarted;
  const workerHasStarted = new Promise(resolve => { workerStarted = resolve; });
  let round = 0;

  const run = chatRuns.startRun({
    agentId: chief.id,
    sessionId: 'sess-detach-1',
    model: chief.model,
    clientMessages: [{ role: 'user', content: 'Research AI marketing trends in parallel' }],
    ws: ws1,
    execute: (channel) => runChatLoop(
      channel,
      chief.id,
      [{ role: 'user', content: 'Research AI marketing trends in parallel' }],
      chief.model,
      'sess-detach-1',
      {
        readShared: () => '',
        async *streamChat() {
          round++;
          if (round === 1) {
            yield {
              type: 'tool_call',
              call: {
                id: 'par-detach',
                function: {
                  name: 'run_parallel',
                  arguments: {
                    assignments: [{ role: 'Detach Trend Analyst', task: 'Analyze trends' }],
                  },
                },
              },
            };
            yield { type: 'done', reason: 'tool_calls' };
          } else {
            yield { type: 'content', delta: 'Final synthesis after tab return.' };
            yield { type: 'done', reason: 'stop' };
          }
        },
        async runWorker(worker, _msgs, _url, _d, workerWs) {
          workerWs.send(JSON.stringify({ type: 'token', jobId: worker.jobId, subAgent: worker.name, delta: 'Live finding chunk...', kind: 'content' }));
          workerStarted();
          await workerGate;
          return 'Complete findings from analyst.';
        },
      },
    ),
  });

  await workerHasStarted;

  // Simulate user switching tabs / navigating away: detach ws1 without aborting.
  chatRuns.detachSubscriber(chief.id, ws1);
  assert.equal(chatRuns.hasActiveRun(chief.id), true);

  // User returns on a new socket ws2: receives full live snapshot with active worker & streaming text.
  const attached = chatRuns.attachSubscriber(chief.id, ws2);
  assert.equal(attached, true);
  const snapshot = ws2.frames.find(f => f.type === 'run_snapshot');
  assert.ok(snapshot);
  assert.equal(snapshot.sessionId, 'sess-detach-1');
  assert.equal(snapshot.liveWorkers.length, 1);
  assert.equal(snapshot.liveWorkers[0].name, 'Detach Trend Analyst');
  assert.equal(snapshot.liveWorkers[0].streamText, 'Live finding chunk...');

  // Let worker finish; ws2 receives live completion + synthesis, and session is saved.
  releaseWorker();
  await run.promise;

  assert.equal(chatRuns.hasActiveRun(chief.id), false);
  assert.ok(ws2.frames.some(f => f.type === 'chunk' && f.content === 'Final synthesis after tab return.'));
  assert.equal(ws2.frames.at(-1).type, 'done');
  const saved = getSession(chief.id, 'sess-detach-1');
  assert.equal(saved.messages.at(-1).content, 'Final synthesis after tab return.');

  // Attaching after completion reports run_idle with the freshly saved sessionId.
  const ws3 = socket();
  assert.equal(chatRuns.attachSubscriber(chief.id, ws3), false);
  assert.deepEqual(ws3.frames[0], { type: 'run_idle', sessionId: 'sess-detach-1' });
});

test('chief creates real Hive group chat rooms, normalizes aliases, broadcasts rooms_changed, and blocks forbidden members', async () => {
  const rooms = require('../lib/rooms');
  const chief = ensureChief(chiefProfile('local'));
  const steward = writeAgent(null, { name: 'Room Steward', persona_role: 'Executive Assistant', model: 'local', tools: [] });
  const hidden = writeAgent(null, { name: 'Hidden Room Member', model: 'local', ephemeral: true });
  const turn = createChiefTurn(chief, {});
  const activityEvents = [];
  const listener = { write: raw => activityEvents.push(JSON.parse(raw.slice(6))) };
  activity.addListener(listener);

  try {
    // Reject forbidden targets (self or hidden/ephemeral agents).
    const selfErr = await turn.execute('create_group_chat', { name: 'Bad Room', members: [CHIEF_ID, steward.name] });
    assert.match(selfErr.error, /Chief of Staff/);
    const hiddenErr = await turn.execute('create_group_chat', { name: 'Bad Room 2', members: [hidden.id] });
    assert.match(hiddenErr.error, /Unknown or ambiguous coworker/);

    // Create a real room mixing an existing coworker (via object alias) and a new specialist role.
    const created = await turn.execute('create_group_chat', {
      title: 'Launch Sync',
      topic: 'Coordinate the Q1 release',
      coworkers: [{ name: steward.name }, 'Brand Designer'],
    });
    assert.equal(created.created, true);
    assert.equal(created.name, 'Launch Sync');
    assert.equal(created.topic, 'Coordinate the Q1 release');
    assert.equal(created.url, `/room/${created.room_id}`);
    assert.equal(created.members.length, 2);
    assert.equal(created.new_coworkers.length, 1);
    assert.equal(created.new_coworkers[0].name, 'Brand Designer');

    // Room is actually persisted in SQLite and visible in list_group_chats.
    const persisted = rooms.getRoom(created.room_id);
    assert.ok(persisted);
    assert.equal(persisted.members.length, 2);
    assert.ok(persisted.member_ids.includes(steward.id));
    assert.ok(persisted.member_ids.includes(created.new_coworkers[0].id));

    const listed = await turn.execute('list_group_chats', {});
    assert.ok(listed.rooms.some(r => r.id === created.room_id && r.name === 'Launch Sync'));

    // Activity stream notified connected sidebars to refresh rooms.
    assert.ok(activityEvents.some(e => e.type === 'rooms_changed' && e.roomId === created.room_id));

    // Update the room (rename, topic, add new specialist, remove existing steward).
    const updated = await turn.execute('update_group_chat', {
      room: created.room_id,
      name: 'Launch War Room',
      topic: 'Ship v2.2.1 cleanly',
      add_members: ['QA Engineer'],
      remove_members: [steward.name],
    });
    assert.equal(updated.updated, true);
    assert.equal(updated.name, 'Launch War Room');
    assert.equal(updated.topic, 'Ship v2.2.1 cleanly');
    assert.equal(updated.members.length, 2);
    assert.ok(updated.members.some(m => m.name === 'Brand Designer'));
    assert.ok(updated.members.some(m => m.name === 'QA Engineer'));
    assert.ok(!updated.members.some(m => m.id === steward.id));

    // Delete the room and verify persistence + rooms_changed broadcast.
    const deleted = await turn.execute('delete_group_chat', { room: 'Launch War Room' });
    assert.equal(deleted.deleted, true);
    assert.equal(rooms.getRoom(created.room_id), null);
    assert.ok(activityEvents.filter(e => e.type === 'rooms_changed' && e.roomId === created.room_id).length >= 3);
  } finally {
    activity.removeListener(listener);
  }
});

test('chief has full coworker management permissions (list, inspect, hire, update, memory, delete) and broadcasts agents_changed', async () => {
  const { readMemory } = require('../lib/tools/shared');
  const chief = ensureChief(chiefProfile('local'));
  const unmodeled = writeAgent(null, { name: 'Unmodeled Draft', persona_role: 'Draft Role', model: '' });
  const hidden = writeAgent(null, { name: 'Hidden Managed', model: 'local', ephemeral: true });
  const turn = createChiefTurn(chief, {});
  const activityEvents = [];
  const listener = { write: raw => activityEvents.push(JSON.parse(raw.slice(6))) };
  activity.addListener(listener);

  try {
    // list_team includes unmodeled coworkers so Chief can fix them, while excluding self and hidden agents.
    const teamList = await turn.execute('list_team', {});
    assert.ok(teamList.coworkers.some(c => c.id === unmodeled.id && c.model === ''));
    assert.ok(!teamList.coworkers.some(c => c.id === CHIEF_ID || c.id === hidden.id));

    // list_models returns structured model entries.
    const models = await turn.execute('list_models', {});
    assert.ok(Array.isArray(models.models));

    // Full-config hire_coworker with aliases (system_prompt, persona_role) + MEMORY.md.
    const hired = await turn.execute('hire_coworker', {
      name: 'Full Config Analyst',
      persona_role: 'Strategy Lead',
      personality: 'Crisp and skeptical',
      description: 'Leads strategy reviews',
      system_prompt: 'Challenge assumptions.',
      tools: ['memory', 'web_search', 'sandbox', 'agent_tools', 'hive_admin'],
      skills: ['research-brief'],
      temperature: 0.4,
      max_tokens: 2048,
      context_length: 16384,
      reasoning: true,
      avatar_color: '#10b981',
      memory: 'Prefers bullet summaries.',
    });
    assert.equal(hired.hired, true);
    assert.deepEqual(hired.tools, ['memory', 'web_search', 'sandbox', 'agent_tools']);
    assert.ok(activityEvents.some(e => e.type === 'agents_changed' && e.agentId === hired.id));

    // get_coworker inspects all fields including MEMORY.md.
    const inspected = await turn.execute('get_coworker', { coworker: 'Full Config Analyst' });
    assert.equal(inspected.coworker.id, hired.id);
    assert.equal(inspected.coworker.role, 'Strategy Lead');
    assert.equal(inspected.coworker.personality, 'Crisp and skeptical');
    assert.equal(inspected.coworker.system_prompt, 'Challenge assumptions.');
    assert.equal(inspected.coworker.temperature, 0.4);
    assert.equal(inspected.coworker.max_tokens, 2048);
    assert.equal(inspected.coworker.context_length, 16384);
    assert.equal(inspected.coworker.reasoning, true);
    assert.equal(inspected.coworker.avatar_color, '#10b981');
    assert.deepEqual(inspected.coworker.skills, ['research-brief']);
    assert.equal(inspected.coworker.memory, 'Prefers bullet summaries.');

    // update_coworker modifies fields + MEMORY.md and persists them.
    const updated = await turn.execute('update_coworker', {
      coworker: hired.id,
      name: 'Senior Strategy Lead',
      temperature: 0.2,
      reasoning: false,
      add_tools: ['media'],
      remove_tools: ['agent_tools'],
      memory_md: 'Updated strategic context.',
    });
    assert.equal(updated.updated, true);
    assert.equal(updated.name, 'Senior Strategy Lead');
    assert.equal(updated.temperature, 0.2);
    assert.equal(updated.reasoning, false);
    assert.deepEqual(updated.tools, ['memory', 'web_search', 'sandbox', 'media']);
    const saved = readAgent(hired.id);
    assert.equal(saved.name, 'Senior Strategy Lead');
    assert.equal(readMemory(saved.workspace), 'Updated strategic context.');

    // Rejects duplicate name and unconfigured cloud provider keys cleanly.
    const dupErr = await turn.execute('update_coworker', { coworker: unmodeled.id, name: 'Senior Strategy Lead' });
    assert.match(dupErr.error, /already named/i);
    const keyErr = await turn.execute('update_coworker', { coworker: unmodeled.id, model: 'anthropic/claude-sonnet-4-6' });
    assert.match(keyErr.error, /API key is not set/i);

    // Chief can inspect and update its own settings, but cannot delete itself or hidden agents.
    const selfUpdate = await turn.execute('update_coworker', { coworker: CHIEF_ID, temperature: 0.25 });
    assert.equal(selfUpdate.updated, true);
    assert.equal(readAgent(CHIEF_ID).temperature, 0.25);

    const selfDelErr = await turn.execute('delete_coworker', { coworker: CHIEF_ID });
    assert.match(selfDelErr.error, /cannot be deleted/i);
    const hiddenDelErr = await turn.execute('delete_coworker', { coworker: hidden.id });
    assert.match(hiddenDelErr.error, /Unknown or ambiguous coworker/i);

    // delete_coworker permanently removes a regular coworker and broadcasts agents_changed.
    const deleted = await turn.execute('delete_coworker', { coworker: 'Senior Strategy Lead' });
    assert.equal(deleted.deleted, true);
    assert.equal(readAgent(hired.id), null);
    assert.ok(activityEvents.filter(e => e.type === 'agents_changed' && e.agentId === hired.id).length >= 3);
  } finally {
    activity.removeListener(listener);
  }
});
