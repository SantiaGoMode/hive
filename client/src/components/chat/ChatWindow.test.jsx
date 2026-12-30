// @vitest-environment jsdom
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { ChatWindow } from './ChatWindow';
import { useAgentStore } from '../../stores/agentStore';
import { useRoomStore } from '../../stores/roomStore';
import { useActivityStore } from '../../stores/activityStore';

// ── Mock WebSocket ────────────────────────────────────────────────────────────
// Captures instances so tests can drive server frames through onmessage.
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

const AGENT = { id: 'a1', name: 'Testbot', model: 'llama3', avatar_color: '#d97706', tools: [] };

function lastSocket() {
  return MockWebSocket.instances[MockWebSocket.instances.length - 1];
}

async function sendMessage(text) {
  const box = screen.getByPlaceholderText('Message…');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
  const ws = lastSocket();
  await act(async () => { ws.open(); });
  return ws;
}

describe('ChatWindow streaming state machine', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup(); // vitest runs without globals:true, so auto-cleanup never registers
    useActivityStore.setState({ statuses: {}, jobs: {}, chats: {} });
    vi.unstubAllGlobals();
  });

  it('disables input while streaming and sends the chat frame on open', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('hello');

    expect(ws.sent).toHaveLength(1);
    const frame = JSON.parse(ws.sent[0]);
    expect(frame.type).toBe('chat');
    expect(frame.messages.at(-1)).toEqual({ role: 'user', content: 'hello' });
    // Input is disabled during generation.
    expect(screen.getByPlaceholderText('Message…').disabled).toBe(true);
  });

  it('streams chunks and re-enables input on done', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('hi');

    await act(async () => {
      ws.serverSend({ type: 'chunk', content: 'Hello ' });
      ws.serverSend({ type: 'chunk', content: 'there' });
      ws.serverSend({ type: 'done' });
    });

    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByPlaceholderText('Message…').disabled).toBe(false);
  });

  it('keeps thinking chunks out of the answer and shows a reasoning disclosure', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('why?');

    await act(async () => {
      ws.serverSend({ type: 'chunk', content: 'pondering the question', kind: 'thinking' });
      ws.serverSend({ type: 'chunk', content: 'The answer is 42.' });
      ws.serverSend({ type: 'done' });
    });

    // Answer text must not contain the reasoning.
    expect(screen.getByText('The answer is 42.')).toBeTruthy();
    expect(screen.queryByText(/pondering the question.*The answer/)).toBeNull();
    // Reasoning is behind a collapsible disclosure on the final message.
    expect(screen.getByText('Reasoning')).toBeTruthy();
    expect(screen.getByText('pondering the question')).toBeTruthy();
  });

  it('survives a malformed frame without wedging the input (finding #4)', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('hi');

    await act(async () => {
      ws.serverSend('{not json');
      ws.serverSend({ type: 'chunk', content: 'still alive' });
      ws.serverSend({ type: 'done' });
    });

    expect(screen.getByText('still alive')).toBeTruthy();
    expect(screen.getByPlaceholderText('Message…').disabled).toBe(false);
  });

  it('recovers when the socket closes without a terminal frame', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('hi');

    await act(async () => {
      ws.serverSend({ type: 'chunk', content: 'partial' });
      ws.close();
    });

    // Partial text is committed and the composer is usable again.
    expect(screen.getByText('partial')).toBeTruthy();
    expect(screen.getByPlaceholderText('Message…').disabled).toBe(false);
  });

  it('matches tool results by call id, not name (Low: parallel same-tool calls)', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('run tools');

    await act(async () => {
      ws.serverSend({ type: 'done_partial' });
      ws.serverSend({ type: 'tool_call', id: 'c1', name: 'web_search', args: { q: 'a' } });
      ws.serverSend({ type: 'tool_call', id: 'c2', name: 'web_search', args: { q: 'b' } });
      // Second call finishes first — must not resolve the first card.
      ws.serverSend({ type: 'tool_result', id: 'c2', name: 'web_search', result: { result: 'B' } });
    });

    // One call still pending (spinner), one done — both rendered.
    const cards = screen.getAllByText('web_search');
    expect(cards).toHaveLength(2);

    await act(async () => {
      ws.serverSend({ type: 'tool_result', id: 'c1', name: 'web_search', result: { result: 'A' } });
      ws.serverSend({ type: 'done' });
    });
    expect(screen.getByPlaceholderText('Message…').disabled).toBe(false);
  });

  it('shows a named assignment and keeps the worker result separate from the chief reply', async () => {
    render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);
    const ws = await sendMessage('Review this');
    await act(async () => {
      ws.serverSend({ type: 'tool_call', id: 'job', name: 'spawn_specialist', args: { role: 'Editor', task: 'Check the headline' } });
    });
    expect(screen.getByText('Editor')).toBeTruthy();
    await act(async () => {
      ws.serverSend({ type: 'tool_result', id: 'job', name: 'spawn_specialist', result: { name: 'Editor', response: 'Cut two words.' } });
      ws.serverSend({ type: 'chunk', content: 'Here is a shorter headline.' });
      ws.serverSend({ type: 'done' });
    });
    expect(screen.getByText('Here is a shorter headline.')).toBeTruthy();
    expect(screen.getByText('Cut two words.').closest('details')).toBeTruthy();
  });

  it('shows parallel workers with real-time streaming tokens, sub-tool activity, live sidebar refresh, and completion counts', async () => {
    const fetchSpy = vi.spyOn(useAgentStore.getState(), 'fetchAgents').mockResolvedValue();
    try {
      render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);
      const ws = await sendMessage('Analyze pricing and risks in parallel');

      await act(async () => {
        ws.serverSend({ type: 'done_partial' });
        ws.serverSend({ type: 'tool_call', id: 'j1', name: 'delegate_task', args: { coworker: 'Maya', task: 'Research competitor pricing' } });
        ws.serverSend({ type: 'tool_call', id: 'j2', name: 'spawn_specialist', args: { role: 'Risk Critic', task: 'Identify launch risks' } });
        ws.serverSend({
          type: 'worker_start', jobId: 'j1', parentCallId: 'j1', agentId: 'a-maya', name: 'Maya', role: 'Pricing Lead',
          avatarColor: '#10b981', model: 'anthropic/claude-sonnet-4-6', task: 'Research competitor pricing', created: false, startedAt: Date.now(),
        });
        ws.serverSend({
          type: 'worker_start', jobId: 'j2', parentCallId: 'j2', agentId: 'a-risk', name: 'Risk Critic', role: 'Risk Critic',
          avatarColor: '#8b5cf6', model: 'llama3', task: 'Identify launch risks', created: true, startedAt: Date.now(),
        });
      });

      expect(fetchSpy).toHaveBeenCalled();
      expect(screen.getByText('2 agents working in parallel')).toBeTruthy();
      expect(screen.getByText('0/2 done')).toBeTruthy();
      expect(screen.getByText('Maya')).toBeTruthy();
      expect(screen.getByText('Risk Critic')).toBeTruthy();
      expect(screen.getByText('New')).toBeTruthy();
      expect(screen.getByText('Research competitor pricing')).toBeTruthy();
      expect(screen.getByText('Identify launch risks')).toBeTruthy();

      // Worker 1 calls web_search while Worker 2 streams live output tokens.
      await act(async () => {
        ws.serverSend({ type: 'sub_tool_call', id: 'st1', jobId: 'j1', subAgent: 'Maya', name: 'web_search', args: { query: 'SaaS pricing tiers' } });
        ws.serverSend({ type: 'token', jobId: 'j2', subAgent: 'Risk Critic', kind: 'content', delta: 'Top risk: churn on annual lock-in.' });
      });

      expect(screen.getByText('Running web_search…')).toBeTruthy();
      expect(screen.getByText(/Top risk: churn on annual lock-in\./)).toBeTruthy();

      // Worker 2 finishes while Worker 1 is still running.
      await act(async () => {
        ws.serverSend({ type: 'sub_tool_result', id: 'st1', jobId: 'j1', subAgent: 'Maya', name: 'web_search', result: { result: 'found 3 tiers' } });
        ws.serverSend({ type: 'worker_done', jobId: 'j2', parentCallId: 'j2', agentId: 'a-risk', name: 'Risk Critic', status: 'done', durationMs: 1200, response: 'Top risk: churn on annual lock-in.' });
        ws.serverSend({ type: 'tool_result', id: 'j2', name: 'spawn_specialist', result: { name: 'Risk Critic', response: 'Top risk: churn on annual lock-in.' } });
      });

      expect(screen.getByText('1/2 done')).toBeTruthy();
      expect(screen.getByText('Maya is working')).toBeTruthy();

      // Worker 1 finishes and Chief synthesizes.
      await act(async () => {
        ws.serverSend({ type: 'worker_done', jobId: 'j1', parentCallId: 'j1', agentId: 'a-maya', name: 'Maya', status: 'done', durationMs: 2400, response: 'Competitors average $29/mo.' });
        ws.serverSend({ type: 'tool_result', id: 'j1', name: 'delegate_task', result: { name: 'Maya', response: 'Competitors average $29/mo.' } });
        ws.serverSend({ type: 'chunk', content: 'Launch at $29/mo with monthly billing.' });
        ws.serverSend({ type: 'done' });
      });

      expect(screen.getByText('Launch at $29/mo with monthly billing.')).toBeTruthy();
      expect(screen.getByText('Competitors average $29/mo.').closest('details')).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps completed work and distinguishes stopped assignments from failures', async () => {
    render(<ChatWindow agent={AGENT} />);
    const ws = await sendMessage('Compare three reports');
    await act(async () => {
      ws.serverSend({ type: 'tool_call', name: 'run_parallel', id: 'p', args: {
        assignments: ['One', 'Two', 'Three'].map(role => ({ role, task: 'Research' })),
      } });
      ws.serverSend({ type: 'worker_done', jobId: 'p:0', status: 'done', response: 'Confirmed' });
      ws.serverSend({ type: 'worker_done', jobId: 'p:1', status: 'error', error: 'No data' });
      ws.serverSend({ type: 'worker_done', jobId: 'p:2', status: 'stopped' });
      ws.serverSend({ type: 'stopped' });
    });
    expect(screen.getByText('1 done · 1 failed · 1 stopped')).toBeTruthy();
    expect(screen.getByText('Confirmed')).toBeTruthy();
    expect(screen.getByText('No data')).toBeTruthy();
  });

  it('renders run_parallel live cards and persists a grouped parallel summary after done', async () => {
    const fetchSpy = vi.spyOn(useAgentStore.getState(), 'fetchAgents').mockResolvedValue();
    try {
      render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);
      const ws = await sendMessage('Run two specialists in parallel');

      await act(async () => {
        ws.serverSend({ type: 'done_partial' });
        ws.serverSend({
          type: 'tool_call',
          id: 'par1',
          name: 'run_parallel',
          args: {
            assignments: [
              { role: 'Strategist', task: 'Outline GTM' },
              { role: 'Critic', task: 'Stress-test GTM' },
            ],
          },
        });
        ws.serverSend({ type: 'worker_start', jobId: 'par1:0', parentCallId: 'par1', agentId: 'a-strat', name: 'Strategist', role: 'Strategist', created: true, task: 'Outline GTM', startedAt: Date.now() });
        ws.serverSend({ type: 'worker_start', jobId: 'par1:1', parentCallId: 'par1', agentId: 'a-crit', name: 'Critic', role: 'Critic', created: true, task: 'Stress-test GTM', startedAt: Date.now() });
      });

      expect(screen.getByText('2 agents working in parallel')).toBeTruthy();
      expect(screen.getByText('Strategist')).toBeTruthy();
      expect(screen.getByText('Critic')).toBeTruthy();

      await act(async () => {
        ws.serverSend({
          type: 'tool_result',
          id: 'par1',
          name: 'run_parallel',
          result: {
            parallel: true,
            results: [
              { jobId: 'par1:0', agentId: 'a-strat', name: 'Strategist', role: 'Strategist', created: true, task: 'Outline GTM', status: 'done', durationMs: 900, response: 'Start with design partners.' },
              { jobId: 'par1:1', agentId: 'a-crit', name: 'Critic', role: 'Critic', created: true, task: 'Stress-test GTM', status: 'done', durationMs: 1100, response: 'Watch CAC payback.' },
            ],
          },
        });
        ws.serverSend({ type: 'chunk', content: 'Combined GTM plan.' });
        ws.serverSend({ type: 'done' });
      });

      expect(screen.getByText('Combined GTM plan.')).toBeTruthy();
      expect(screen.getByText('2 agents worked in parallel')).toBeTruthy();
      expect(screen.getByText('Start with design partners.').closest('details')).toBeTruthy();
      expect(screen.getByText('Watch CAC payback.').closest('details')).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('does not send when the agent has no model', () => {
    render(<ChatWindow agent={{ ...AGENT, model: '' }} />);
    const box = screen.getByPlaceholderText('No model assigned — edit this agent first');
    expect(box.disabled).toBe(true);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('shows live thinking status, streams reasoning live, and sends reasoning toggle in chat frame', async () => {
    const qwenAgent = { ...AGENT, model: 'qwen3:8b' };
    render(<ChatWindow agent={qwenAgent} />);
    const toggle = screen.getByRole('button', { name: /Thinking/i });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    const ws = await sendMessage('think carefully');
    const frame = JSON.parse(ws.sent[0]);
    expect(frame.reasoning).toBe(true);
    expect(screen.getByText(/Thinking with qwen3:8b/)).toBeTruthy();

    await act(async () => {
      ws.serverSend({ type: 'chunk', kind: 'thinking', content: 'Step 1: check constraints.' });
    });
    expect(screen.getByText('Thinking…')).toBeTruthy();
    expect(screen.getByText(/Step 1: check constraints\./)).toBeTruthy();

    await act(async () => {
      ws.serverSend({ type: 'done_partial' });
      ws.serverSend({ type: 'tool_call', id: 't1', name: 'web_search', args: { query: 'hive' } });
    });
    expect(screen.getByText('Running web_search…')).toBeTruthy();

    await act(async () => {
      ws.serverSend({ type: 'tool_result', id: 't1', name: 'web_search', result: { result: 'ok' } });
      ws.serverSend({ type: 'chunk', content: 'Done!' });
      ws.serverSend({ type: 'done' });
    });
    expect(screen.getByText('Done!')).toBeTruthy();
  });

  it('auto-sends initialPrompt once when navigated from the Home command bar', async () => {
    const onConsumed = vi.fn();
    await act(async () => {
      render(<StrictMode>
        <ChatWindow agent={AGENT} initialPrompt="Summarize today's priorities" onInitialPromptConsumed={onConsumed} />
      </StrictMode>);
    });
    expect(MockWebSocket.instances).toHaveLength(1);

    const ws = lastSocket();
    expect(ws).toBeTruthy();
    await act(async () => { ws.open(); });

    expect(ws.sent).toHaveLength(1);
    const frame = JSON.parse(ws.sent[0]);
    expect(frame.messages.at(-1)).toEqual({ role: 'user', content: "Summarize today's priorities" });
    expect(onConsumed).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit older thread separate from delegated work and other active chats', async () => {
    useActivityStore.setState({ statuses: { a1: 'streaming' } });
    render(<ChatWindow agent={AGENT} initialSessionId="old" lockToSession />);
    expect(MockWebSocket.instances).toHaveLength(0);
    await act(async () => useActivityStore.setState({ chats: { a1: 'new' } }));
    expect(MockWebSocket.instances).toHaveLength(0);
    const input = screen.getByPlaceholderText('Message…');
    fireEvent.change(input, { target: { value: 'draft' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('draft');
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('re-attaches to an active background run when returning to the Chief of Staff tab', async () => {
    useActivityStore.setState({ statuses: { 'chief-of-staff': 'streaming' }, jobs: {}, chats: { 'chief-of-staff': 'sess-live' } });
    render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);

    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = lastSocket();
    await act(async () => { ws.open(); });

    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'attach' });

    await act(async () => {
      ws.serverSend({
        type: 'run_snapshot',
        agentId: 'chief-of-staff',
        sessionId: 'sess-live',
        startedAt: Date.now() - 2500,
        messages: [{ role: 'user', content: 'Research AI marketing trends', timestamp: Date.now() - 2500 }],
        phase: 'tools',
        priorText: '',
        currentText: '',
        streamingText: '',
        streamingThinking: '',
        thinkingDurationMs: null,
        liveTools: [{ id: 'p1', name: 'run_parallel', args: { assignments: [] }, result: null, status: 'pending' }],
        liveWorkers: [
          {
            jobId: 'p1:0', parentCallId: 'p1', agentId: 'w1', name: 'Marketing Trend Analyst',
            role: 'Marketing Trend Analyst', avatarColor: '#10b981', model: 'llama3',
            task: 'Analyze 2026 trends', created: true, status: 'running', phase: 'writing',
            currentTool: null, currentToolArgs: null, subTools: [], streamThinking: '',
            streamText: 'AI creative adoption rose 40%.', response: null, error: null,
            startedAt: Date.now() - 2000, finishedAt: null, durationMs: null,
          },
        ],
        compactedInfo: null,
        stats: null,
        sessionSaveError: null,
      });
    });

    expect(screen.getByText('Research AI marketing trends')).toBeTruthy();
    expect(screen.getByText('Marketing Trend Analyst')).toBeTruthy();
    expect(screen.getByText(/AI creative adoption rose 40%\./)).toBeTruthy();

    await act(async () => {
      ws.serverSend({ type: 'chunk', content: 'Final combined synthesis.' });
      ws.serverSend({ type: 'done', sessionId: 'sess-live' });
    });

    expect(screen.getByText('Final combined synthesis.')).toBeTruthy();
  });

  it('renders a clickable group chat card and refreshes rooms and agents on create_group_chat', async () => {
    const fetchRoomsSpy = vi.spyOn(useRoomStore.getState(), 'fetchRooms').mockResolvedValue();
    const fetchAgentsSpy = vi.spyOn(useAgentStore.getState(), 'fetchAgents').mockResolvedValue();
    try {
      render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);
      const ws = await sendMessage('Create a group chat with 2 coworkers');

      await act(async () => {
        ws.serverSend({ type: 'done_partial' });
        ws.serverSend({
          type: 'tool_call',
          id: 'room-1',
          name: 'create_group_chat',
          args: { name: 'Launch Sync', topic: 'Plan launch', members: ['Steward', 'Brand Designer'] },
        });
        ws.serverSend({
          type: 'tool_result',
          id: 'room-1',
          name: 'create_group_chat',
          result: {
            created: true,
            room_id: 'rm42',
            name: 'Launch Sync',
            topic: 'Plan launch',
            url: '/room/rm42',
            members: [
              { id: 'a-steward', name: 'Steward', role: 'Executive Assistant', avatar_color: '#f59e0b' },
              { id: 'a-brand', name: 'Brand Designer', role: 'Brand Designer', avatar_color: '#8b5cf6' },
            ],
            new_coworkers: [{ id: 'a-brand', name: 'Brand Designer', role: 'Brand Designer' }],
          },
        });
        ws.serverSend({ type: 'chunk', content: 'Created [Launch Sync](/room/rm42).' });
        ws.serverSend({ type: 'done', sessionId: 'sess-room' });
      });

      expect(fetchRoomsSpy).toHaveBeenCalled();
      expect(fetchAgentsSpy).toHaveBeenCalled();
      expect(screen.getByText('Group chat ready')).toBeTruthy();
      expect(screen.getByText('Steward')).toBeTruthy();
      expect(screen.getByText('Brand Designer')).toBeTruthy();
      const openLink = screen.getByRole('link', { name: /Open room/i });
      expect(openLink.getAttribute('href')).toBe('/room/rm42');
    } finally {
      fetchRoomsSpy.mockRestore();
      fetchAgentsSpy.mockRestore();
    }
  });

  it('refreshes agents and renders clean cards on update_coworker and delete_coworker', async () => {
    const fetchAgentsSpy = vi.spyOn(useAgentStore.getState(), 'fetchAgents').mockResolvedValue();
    try {
      render(<ChatWindow agent={{ ...AGENT, id: 'chief-of-staff' }} />);
      const ws = await sendMessage('Update Alice and remove Bob');

      await act(async () => {
        ws.serverSend({ type: 'done_partial' });
        ws.serverSend({ type: 'tool_call', id: 'u1', name: 'update_coworker', args: { coworker: 'Alice', model: 'gemma4:e4b' } });
        ws.serverSend({ type: 'tool_result', id: 'u1', name: 'update_coworker', result: { updated: true, id: 'a-alice', name: 'Alice', model: 'gemma4:e4b' } });
        ws.serverSend({ type: 'tool_call', id: 'd1', name: 'delete_coworker', args: { coworker: 'Bob' } });
        ws.serverSend({ type: 'tool_result', id: 'd1', name: 'delete_coworker', result: { deleted: true, id: 'a-bob', name: 'Bob' } });
        ws.serverSend({ type: 'chunk', content: 'Updated Alice and removed Bob.' });
        ws.serverSend({ type: 'done', sessionId: 'sess-mgmt' });
      });

      expect(fetchAgentsSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Updated Alice')).toBeTruthy();
      expect(screen.getByText('Deleted Bob')).toBeTruthy();
      expect(screen.getByText('Updated Alice and removed Bob.')).toBeTruthy();
    } finally {
      fetchAgentsSpy.mockRestore();
    }
  });
});
