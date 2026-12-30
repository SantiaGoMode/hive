// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoomPage } from './RoomPage';
import { useActivityStore, applyActivityFrame } from '../stores/activityStore';
import {
  detectMentionQuery,
  buildMentionTag,
  insertMentionText,
  parseMentionedMembers,
} from '../lib/roomMentions';
import { api } from '../lib/api';

afterEach(() => {
  cleanup();
  useActivityStore.setState({ statuses: {}, chats: {}, rooms: {}, jobs: {} });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Room @mention autocomplete helpers', () => {
  it('detects active @mention tokens and disambiguates duplicate first names', () => {
    expect(detectMentionQuery('Hey @sa', 7)).toEqual({ start: 4, end: 7, query: 'sa' });
    expect(detectMentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(detectMentionQuery('email@example.com', 17)).toBeNull();

    const members = [
      { id: '1', name: 'Sam Patel' },
      { id: '2', name: 'Sam Carter' },
      { id: '3', name: 'Iris Morgan' },
    ];
    expect(buildMentionTag(members[2], members)).toBe('@Iris');
    expect(buildMentionTag(members[0], members)).toBe('@Sam Patel');

    const inserted = insertMentionText('Hey @sa', { start: 4, end: 7, query: 'sa' }, '@Sam Patel');
    expect(inserted).toEqual({ nextText: 'Hey @Sam Patel ', nextCursor: 15 });

    // Shared first words do not collide when mentioning @Full Name
    const matched = parseMentionedMembers('Hey @Sam Patel check this', members);
    expect(matched.map(m => m.id)).toEqual(['1']);
  });
});

describe('RoomPage composer @mention popover and attachments', () => {
  it('opens @mention autocomplete on typing @ and inserts selected coworker on Enter', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.spyOn(api, 'getRoom').mockResolvedValue({
      id: 'r1',
      name: 'engineering',
      topic: 'PRs & architecture',
      member_ids: ['a1', 'a2'],
      members: [
        { id: 'a1', name: 'Iris Morgan', persona_role: 'Research Analyst', avatar_color: '#0ea5e9', model: 'qwen3:8b' },
        { id: 'a2', name: 'Sam Patel', persona_role: 'Software Engineer', avatar_color: '#10b981', model: 'qwen3:8b' },
      ],
      messages: [],
    });

    render(
      <MemoryRouter initialEntries={['/room/r1']}>
        <Routes>
          <Route path="/room/:roomId" element={<RoomPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const textarea = await screen.findByPlaceholderText(/Message #engineering/);
    fireEvent.change(textarea, { target: { value: 'Hey @sa', selectionStart: 7 } });

    const listbox = await screen.findByRole('listbox', { name: 'Mention a coworker' });
    expect(listbox.textContent).toContain('Sam Patel');

    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(textarea.value).toBe('Hey @Sam ');
      expect(screen.queryByRole('listbox', { name: 'Mention a coworker' })).toBeNull();
      expect(screen.getByText('Replying: @Sam Patel')).toBeTruthy();
    });
  });

  it('attaches a file via the composer file picker and renders a removable attachment chip', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.spyOn(api, 'getRoom').mockResolvedValue({
      id: 'r1',
      name: 'engineering',
      topic: '',
      member_ids: ['a1'],
      members: [
        { id: 'a1', name: 'Sam Patel', persona_role: 'Software Engineer', avatar_color: '#10b981', model: 'qwen3:8b' },
      ],
      messages: [],
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/room/r1']}>
        <Routes>
          <Route path="/room/:roomId" element={<RoomPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByPlaceholderText(/Message #engineering/);
    const fileInput = container.querySelector('input[type="file"]');
    const file = new File(['console.log("hi")'], 'notes.js', { type: 'text/javascript' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText('notes.js')).toBeTruthy();
    const sendBtn = screen.getByTitle('Send to room (Enter)');
    expect(sendBtn.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.js' }));
    expect(screen.queryByText('notes.js')).toBeNull();
  });
});

it('sets the mention caret before immediate typing or paste, even in the middle of a draft', async () => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, 'getRoom').mockResolvedValue({
    id: 'r1', name: 'editorial', messages: [],
    members: [{ id: 'avery', name: 'Avery', model: 'local' }],
  });
  render(
    <MemoryRouter initialEntries={['/room/r1']}>
      <Routes><Route path="/room/:roomId" element={<RoomPage />} /></Routes>
    </MemoryRouter>,
  );
  const input = await screen.findByPlaceholderText(/Message #editorial/);
  fireEvent.change(input, { target: { value: '@Avlater', selectionStart: 3 } });
  fireEvent.keyDown(input, { key: 'Tab' });
  expect(input.value).toBe('@Avery later');
  expect(input.selectionStart).toBe(7);
  input.setRangeText('Please confirm ', input.selectionStart, input.selectionEnd, 'end');
  fireEvent.input(input);
  await new Promise(resolve => requestAnimationFrame(resolve));
  expect(input.value).toBe('@Avery Please confirm later');
  expect(input.selectionStart).toBe('@Avery Please confirm '.length);
});

describe('RoomPage background continuity and live re-attach', () => {
  class MockWebSocket {
    static instances = [];
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      this.onopen = this.onmessage = this.onerror = this.onclose = null;
      MockWebSocket.instances.push(this);
    }
    open() {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.();
    }
    serverSend(frame) {
      this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
    }
    send(data) { this.sent.push(data); }
    close() {
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.();
    }
  }

  it('tracks active room status via activity frames and re-attaches with deduplicated messages on return', async () => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    window.HTMLElement.prototype.scrollIntoView = vi.fn();

    applyActivityFrame({ type: 'room_activity', roomId: 'r-bg', status: 'streaming' });
    expect(useActivityStore.getState().rooms['r-bg']).toBe('streaming');

    vi.spyOn(api, 'getRoom').mockResolvedValue({
      id: 'r-bg',
      name: 'product-sync',
      topic: 'Roadmap',
      active: true,
      members: [
        { id: 'a1', name: 'Iris Morgan', persona_role: 'Research Analyst', avatar_color: '#0ea5e9', model: 'qwen3:8b' },
      ],
      messages: [
        { id: 'u1', role: 'user', content: 'Hello everyone', timestamp: Date.now() - 2000 },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/room/r-bg']}>
        <Routes><Route path="/room/:roomId" element={<RoomPage />} /></Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0];
    await act(async () => { ws.open(); });

    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'attach' });

    await act(async () => {
      ws.serverSend({
        type: 'room_snapshot',
        roomId: 'r-bg',
        startedAt: Date.now() - 1500,
        activeSpeaker: {
          agentId: 'a1',
          agentName: 'Iris Morgan',
          agentRole: 'Research Analyst',
          agentColor: '#0ea5e9',
          model: 'qwen3:8b',
          turnIndex: 0,
          totalTurns: 1,
          upcomingNames: [],
        },
        priorText: '',
        currentText: '',
        streamingText: '',
        streamingThinking: 'Drafting a friendly greeting…',
        thinkingDurationMs: null,
        liveTools: [],
        completedMessages: [
          { id: 'u1', role: 'user', content: 'Hello everyone', timestamp: Date.now() - 2000 },
        ],
      });
    });

    // User message appears once (deduplicated against GET /api/rooms/:id) while thinking streams live.
    expect(screen.getAllByText('Hello everyone')).toHaveLength(1);
    expect(screen.getByText(/Drafting a friendly greeting/)).toBeTruthy();

    await act(async () => {
      ws.serverSend({ type: 'chunk', agentId: 'a1', content: 'Hi there! Ready to plan.' });
      ws.serverSend({
        type: 'room_turn_done',
        agentId: 'a1',
        message: {
          id: 'm1',
          role: 'assistant',
          agent_id: 'a1',
          agent_name: 'Iris Morgan',
          agent_role: 'Research Analyst',
          agent_color: '#0ea5e9',
          content: 'Hi there! Ready to plan.',
          thinking: 'Drafting a friendly greeting…',
          timestamp: Date.now(),
        },
      });
      ws.serverSend({ type: 'room_done', roomId: 'r-bg' });
    });

    expect(screen.getByText('Hi there! Ready to plan.')).toBeTruthy();

    applyActivityFrame({ type: 'room_activity', roomId: 'r-bg', status: 'idle' });
    expect(useActivityStore.getState().rooms['r-bg']).toBeUndefined();
  });
});
