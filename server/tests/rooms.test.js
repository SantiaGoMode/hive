const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../app');
const { writeAgent, deleteAgent } = require('../lib/agentParser');
const rooms = require('../lib/rooms');

const TEST_TOKEN = 'rooms-test-token';
process.env.HIVE_AUTH_TOKEN = TEST_TOKEN;

const { app } = createApp({ isReady: () => true });
const createdAgents = [];
const createdRooms = [];

function authed(req) {
  return req.set('x-hive-auth-token', TEST_TOKEN);
}

afterEach(() => {
  while (createdRooms.length) {
    try { rooms.deleteRoom(createdRooms.pop()); } catch { /* ignore */ }
  }
  while (createdAgents.length) {
    try { deleteAgent(createdAgents.pop()); } catch { /* ignore */ }
  }
});

describe('Rooms REST API', () => {
  it('requires auth and creates, reads, updates, clears, and deletes a room with coworker members', async () => {
    const unauthed = await request(app).get('/api/rooms');
    assert.equal(unauthed.status, 401);

    const a1 = writeAgent(null, { name: 'Iris Morgan', persona_role: 'Research Analyst', model: 'qwen3:8b' });
    const a2 = writeAgent(null, { name: 'Sam Patel', persona_role: 'Software Engineer', model: 'qwen3:8b' });
    createdAgents.push(a1.id, a2.id);

    const bad = await authed(request(app).post('/api/rooms')).send({ name: '   ' });
    assert.equal(bad.status, 400);

    const created = await authed(request(app).post('/api/rooms'))
      .send({ name: 'engineering', topic: 'Architecture & PRs', member_ids: [a1.id, a2.id] });
    assert.equal(created.status, 201);
    createdRooms.push(created.body.id);
    assert.equal(created.body.name, 'engineering');
    assert.equal(created.body.members.length, 2);

    const list = await authed(request(app).get('/api/rooms'));
    assert.equal(list.status, 200);
    assert.ok(list.body.some(r => r.id === created.body.id));

    rooms.appendRoomMessage(created.body.id, { role: 'user', content: 'Hello team' });
    const fetched = await authed(request(app).get(`/api/rooms/${created.body.id}`));
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.messages.length, 1);

    const updated = await authed(request(app).put(`/api/rooms/${created.body.id}`))
      .send({ topic: 'Updated charter', member_ids: [a1.id] });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.topic, 'Updated charter');
    assert.equal(updated.body.members.length, 1);

    const cleared = await authed(request(app).delete(`/api/rooms/${created.body.id}/messages`));
    assert.equal(cleared.status, 200);
    assert.equal(rooms.getRoom(created.body.id).messages.length, 0);

    const removed = await authed(request(app).delete(`/api/rooms/${created.body.id}`));
    assert.equal(removed.status, 200);
    createdRooms.pop();
    const missing = await authed(request(app).get(`/api/rooms/${created.body.id}`));
    assert.equal(missing.status, 404);
  });
});

describe('Rooms @mention routing and multi-coworker turn orchestration', () => {
  it('routes @mentions in order and falls back to all modeled room members', () => {
    const room = {
      members: [
        { id: 'a1', name: 'Iris Morgan', model: 'qwen3:8b' },
        { id: 'a2', name: 'Sam Patel', model: 'gpt-5' },
        { id: 'a3', name: 'Unconfigured Bot', model: '' },
      ],
    };

    assert.deepEqual(
      rooms.parseMentionedMemberIds('Hey @Sam, can you check what @Iris Morgan found?', room.members),
      ['a2', 'a1'],
    );
    assert.deepEqual(
      rooms.selectResponders(room, 'Hey @Sam please review').map(m => m.id),
      ['a2'],
    );
    assert.deepEqual(
      rooms.selectResponders(room, 'What do you all think?').map(m => m.id),
      ['a1', 'a2'],
    );
  });

  it('streams two coworkers sequentially so coworker #2 sees coworker #1 reply in context', async () => {
    const a1 = writeAgent(null, { name: 'Iris Morgan', persona_role: 'Research Analyst', model: 'qwen3:8b' });
    const a2 = writeAgent(null, { name: 'Sam Patel', persona_role: 'Software Engineer', model: 'qwen3:8b' });
    createdAgents.push(a1.id, a2.id);

    const room = rooms.createRoom({
      name: 'product-sync',
      topic: 'Plan next milestone',
      member_ids: [a1.id, a2.id],
    });
    createdRooms.push(room.id);

    const sent = [];
    const ws = { readyState: 1, OPEN: 1, send: (raw) => sent.push(JSON.parse(raw)) };

    const seenPrompts = [];
    async function* fakeStreamChat(_model, { messages }) {
      seenPrompts.push(messages);
      if (seenPrompts.length === 1) {
        yield { type: 'thinking', delta: 'Checking research notes' };
        yield { type: 'content', delta: 'Users strongly prefer group rooms over separate tabs.' };
        yield { type: 'done', reason: 'stop', stats: { tps: 20 } };
      } else {
        yield { type: 'content', delta: 'Agreed with Iris — I can ship Rooms using SQLite + WebSockets.' };
        yield { type: 'done', reason: 'stop', stats: { tps: 25 } };
      }
    }

    await rooms.runRoomChatTurn(ws, room.id, { content: 'Should we replace Colonies with Rooms?', reasoning: true }, {
      streamChat: fakeStreamChat,
    });

    assert.equal(seenPrompts.length, 2);
    // Coworker #2's prompt must contain Coworker #1's reply with speaker attribution.
    const secondPromptJoined = seenPrompts[1].map(m => m.content).join('\n');
    assert.match(secondPromptJoined, /\[Iris Morgan \(Research Analyst\)\]: Users strongly prefer group rooms/);

    const types = sent.map(f => f.type);
    assert.equal(types[0], 'room_user_message');
    assert.equal(types.filter(t => t === 'room_turn_start').length, 2);
    assert.equal(types.filter(t => t === 'room_turn_done').length, 2);
    assert.equal(types[types.length - 1], 'room_done');

    const persisted = rooms.getRoom(room.id);
    assert.equal(persisted.messages.length, 3);
    assert.equal(persisted.messages[1].agent_name, 'Iris Morgan');
    assert.equal(persisted.messages[1].thinking, 'Checking research notes');
    assert.equal(persisted.messages[2].agent_name, 'Sam Patel');

    // Coworker Workday profile stats should reflect room replies + room membership
    const statsRes = await authed(request(app).get(`/api/agents/${a1.id}/stats`));
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.body.room_replies, 1);
    assert.equal(statsRes.body.total_replies, 1);
    assert.equal(statsRes.body.rooms.length, 1);
    assert.equal(statsRes.body.rooms[0].name, 'product-sync');
  });

  it('supports loop-safe organic coworker-to-coworker @mention handoffs', async () => {
    const a1 = writeAgent(null, { name: 'Iris Morgan', persona_role: 'Research Analyst', model: 'qwen3:8b' });
    const a2 = writeAgent(null, { name: 'Sam Patel', persona_role: 'Software Engineer', model: 'qwen3:8b' });
    createdAgents.push(a1.id, a2.id);

    const room = rooms.createRoom({
      name: 'handoff-room',
      member_ids: [a1.id, a2.id],
    });
    createdRooms.push(room.id);

    const sent = [];
    const ws = { readyState: 1, OPEN: 1, send: (raw) => sent.push(JSON.parse(raw)) };

    let calls = 0;
    async function* fakeStreamChat() {
      calls += 1;
      if (calls === 1) {
        // Iris tags Sam to jump in next
        yield { type: 'content', delta: 'Root cause confirmed. @Sam please patch the handler.' };
      } else {
        // Sam mentions Iris back — must NOT re-trigger Iris in the same turn!
        yield { type: 'content', delta: 'On it, thanks @Iris!' };
      }
      yield { type: 'done', reason: 'stop', stats: { tps: 20 } };
    }

    // User addresses ONLY @Iris initially
    await rooms.runRoomChatTurn(ws, room.id, { content: '@Iris can you investigate this bug?' }, {
      streamChat: fakeStreamChat,
    });

    assert.equal(calls, 2);
    const turnStarts = sent.filter(f => f.type === 'room_turn_start');
    assert.equal(turnStarts.length, 2);
    assert.equal(turnStarts[0].agentName, 'Iris Morgan');
    assert.equal(turnStarts[0].handoffFrom, undefined);
    assert.equal(turnStarts[1].agentName, 'Sam Patel');
    assert.equal(turnStarts[1].handoffFrom, 'Iris Morgan');
  });

  it('passes image & file attachments to room coworkers while persisting clean filename tags', async () => {
    const a1 = writeAgent(null, { name: 'Sam Patel', persona_role: 'Software Engineer', model: 'qwen3:8b' });
    createdAgents.push(a1.id);

    const room = rooms.createRoom({ name: 'design-review', member_ids: [a1.id] });
    createdRooms.push(room.id);

    const sent = [];
    const ws = { readyState: 1, OPEN: 1, send: (raw) => sent.push(JSON.parse(raw)) };

    let seenMessages = null;
    async function* fakeStreamChat(_model, { messages }) {
      seenMessages = messages;
      yield { type: 'content', delta: 'Reviewed both the mockup and spec.' };
      yield { type: 'done', reason: 'stop', stats: { tps: 20 } };
    }

    await rooms.runRoomChatTurn(ws, room.id, {
      content: 'Review these files',
      attachments: [
        { type: 'text', name: 'spec.md', content: '# Spec\nUse SQLite.' },
        { type: 'image', name: 'mockup.png', dataUrl: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
      ],
    }, { streamChat: fakeStreamChat });

    const userProviderMsg = seenMessages.find(m => m.role === 'user');
    assert.ok(Array.isArray(userProviderMsg.content));
    assert.ok(userProviderMsg.content.some(p => p.type === 'image_url' && p.image_url.url === 'data:image/png;base64,AAAA'));
    assert.ok(userProviderMsg.content.some(p => p.type === 'text' && p.text.includes('[Attached file: spec.md]')));

    // Persisted message keeps clean filename references without raw base64 blobs
    const persisted = rooms.getRoom(room.id);
    assert.equal(persisted.messages[0].content, 'Review these files\n\n[spec.md] [mockup.png]');
    assert.ok(!persisted.messages[0].content.includes('data:image/png'));
  });

  it('does not collide on shared first words when mentioning @Full Name', () => {
    const qaTester = { id: 'q1', name: 'QA Tester', model: 'qwen3:8b' };
    const qaReviewer = { id: 'q2', name: 'QA Reviewer', model: 'qwen3:8b' };
    const sam = { id: 's1', name: 'Sam Patel', model: 'qwen3:8b' };
    const members = [qaTester, qaReviewer, sam];

    assert.deepEqual(rooms.parseMentionedMemberIds('@QA Tester please check', members), ['q1']);
    assert.deepEqual(rooms.parseMentionedMemberIds('@QA Reviewer sign off', members), ['q2']);
    assert.deepEqual(rooms.parseMentionedMemberIds('@Sam quick question', members), ['s1']);
    assert.deepEqual(rooms.parseMentionedMemberIds('@QA Tester and @QA Reviewer', members), ['q1', 'q2']);
  });

  it('counts only final assistant replies (not intermediate tool-call rounds) in /api/agents/:id/stats', async () => {
    const { saveSession } = require('../lib/sessionWriter');
    const a1 = writeAgent(null, { name: 'Scorecard Tester', model: 'qwen3:8b' });
    createdAgents.push(a1.id);

    // 1 conversational turn with 2 intermediate tool-call assistant rows + 1 final answer
    saveSession(a1.id, 'sess_scorecard_1', [
      { role: 'user', content: 'Check files', timestamp: 1000 },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'list_files', arguments: {} } }], timestamp: 1001 },
      { role: 'tool', content: '{"files":["a.txt"]}', tool_call_id: 'c1', name: 'list_files', timestamp: 1002 },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: { path: 'a.txt' } } }], timestamp: 1003 },
      { role: 'tool', content: '{"content":"ok"}', tool_call_id: 'c2', name: 'read_file', timestamp: 1004 },
      { role: 'assistant', content: 'Found a.txt with ok.', stats: { output_tokens: 42, tps: 25.5 }, timestamp: 1005 },
    ]);

    const res = await authed(request(app).get(`/api/agents/${a1.id}/stats`));
    assert.equal(res.status, 200);
    assert.equal(res.body.dm_replies, 1);
    assert.equal(res.body.total_replies, 1);
    assert.equal(res.body.total_tool_calls, 2);
    assert.equal(res.body.avg_tps, 25.5);
    assert.ok(res.body.last_active);
  });

  it('keeps a room turn running in the background across socket detach and replays snapshot on re-attach', async () => {
    const roomRuns = require('../lib/roomRuns');
    const activity = require('../lib/activityTracker');
    const a1 = writeAgent(null, { name: 'Iris Morgan', persona_role: 'Research Analyst', model: 'qwen3:8b' });
    const a2 = writeAgent(null, { name: 'Sam Patel', persona_role: 'Software Engineer', model: 'qwen3:8b' });
    createdAgents.push(a1.id, a2.id);

    const room = rooms.createRoom({ name: 'bg-room', member_ids: [a1.id, a2.id] });
    createdRooms.push(room.id);

    const makeSocket = () => ({ readyState: 1, OPEN: 1, frames: [], send(raw) { this.frames.push(JSON.parse(raw)); } });
    const ws1 = makeSocket();
    const ws2 = makeSocket();

    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    let startedFirst;
    const firstHasStarted = new Promise(resolve => { startedFirst = resolve; });

    let call = 0;
    async function* gatedStreamChat() {
      call += 1;
      if (call === 1) {
        yield { type: 'thinking', delta: 'Considering the greeting carefully...' };
        startedFirst();
        await firstGate;
        yield { type: 'content', delta: 'Hello from Iris!' };
        yield { type: 'done', reason: 'stop', stats: { tps: 20 } };
      } else {
        yield { type: 'content', delta: 'Hello from Sam too!' };
        yield { type: 'done', reason: 'stop', stats: { tps: 22 } };
      }
    }

    const run = roomRuns.startRun({
      roomId: room.id,
      ws: ws1,
      execute: (channel) => rooms.runRoomChatTurn(channel, room.id, { content: 'Hello everyone', reasoning: true }, {
        streamChat: gatedStreamChat,
      }),
    });

    await firstHasStarted;

    // Simulate switching away to another tab: ws1 closes/detaches WITHOUT aborting.
    roomRuns.detachSubscriber(room.id, ws1);
    assert.equal(roomRuns.hasActiveRun(room.id), true);
    assert.ok(activity.getActiveRooms().includes(room.id));

    // REST GET /api/rooms/:id reports active: true while running in background.
    const liveRes = await authed(request(app).get(`/api/rooms/${room.id}`));
    assert.equal(liveRes.status, 200);
    assert.equal(liveRes.body.active, true);

    // User returns on ws2: receives room_snapshot with active speaker + accumulated thinking.
    const attached = roomRuns.attachSubscriber(room.id, ws2);
    assert.equal(attached, true);
    const snap = ws2.frames.find(f => f.type === 'room_snapshot');
    assert.ok(snap);
    assert.equal(snap.roomId, room.id);
    assert.equal(snap.activeSpeaker.agentName, 'Iris Morgan');
    assert.equal(snap.streamingThinking, 'Considering the greeting carefully...');
    assert.equal(snap.completedMessages.length, 1);

    // Release gate: both Iris and Sam finish and stream live to ws2, persisting to SQLite.
    releaseFirst();
    await run.promise;

    assert.equal(roomRuns.hasActiveRun(room.id), false);
    assert.ok(!activity.getActiveRooms().includes(room.id));
    assert.equal(ws2.frames.at(-1).type, 'room_done');
    const persisted = rooms.getRoom(room.id);
    assert.equal(persisted.messages.length, 3);
    assert.equal(persisted.messages[1].content, 'Hello from Iris!');
    assert.equal(persisted.messages[2].content, 'Hello from Sam too!');

    // Attaching after completion returns room_idle with recentlyFinished: true.
    const ws3 = makeSocket();
    assert.equal(roomRuns.attachSubscriber(room.id, ws3), false);
    assert.deepEqual(ws3.frames[0], { type: 'room_idle', roomId: room.id, recentlyFinished: true });
  });

  it('stops a background room run cleanly when stopRun is called explicitly', async () => {
    const roomRuns = require('../lib/roomRuns');
    const a1 = writeAgent(null, { name: 'Stop Target', model: 'qwen3:8b' });
    createdAgents.push(a1.id);
    const room = rooms.createRoom({ name: 'stop-room', member_ids: [a1.id] });
    createdRooms.push(room.id);

    const ws = { readyState: 1, OPEN: 1, frames: [], send(raw) { this.frames.push(JSON.parse(raw)); } };
    let started;
    const hasStarted = new Promise(resolve => { started = resolve; });

    const run = roomRuns.startRun({
      roomId: room.id,
      ws,
      execute: (channel) => rooms.runRoomChatTurn(channel, room.id, { content: 'Take your time' }, {
        async *streamChat(_model, { signal }) {
          started();
          await new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
          });
        },
      }),
    });

    await hasStarted;
    assert.equal(roomRuns.stopRun(room.id), true);
    await run.promise;

    assert.equal(roomRuns.hasActiveRun(room.id), false);
    assert.equal(ws.frames.at(-1).type, 'stopped');
  });
});
