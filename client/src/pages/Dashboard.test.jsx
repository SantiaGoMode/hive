// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Dashboard } from './Dashboard';
import { CoworkerSidebar } from '../components/ui/CoworkerSidebar';
import { CHIEF_ID, CHIEF_PLACEHOLDER, chiefModels } from '../lib/chiefOfStaff';
import { api } from '../lib/api';
import { useAgentStore } from '../stores/agentStore';
import { useActivityStore, applyActivityFrame } from '../stores/activityStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAgentStore.setState({ agents: [], loading: false });
  useActivityStore.setState(useActivityStore.getInitialState());
});

const models = {
  ollama: [{ id: 'chat-only', tools: false }, { id: 'unknown' }, { id: 'local', tools: true }],
  openai: [{ id: 'not-configured', source: 'fallback' }, { id: 'openai/live', source: 'live' }],
};
const chief = { ...CHIEF_PLACEHOLDER, model: 'local' };
const editor = { id: 'editor', name: 'Editor', model: 'local' };

function Destination() {
  const location = useLocation();
  return <div>{location.pathname} {location.state?.initialPrompt || location.state?.sessionId}</div>;
}

function workspace(agents, element = <Dashboard />) {
  vi.spyOn(api, 'getAgents').mockResolvedValue(agents);
  vi.spyOn(api, 'getAllModels').mockResolvedValue(models);
  vi.spyOn(api, 'getSystemMetrics').mockResolvedValue({});
  vi.spyOn(api, 'getRooms').mockResolvedValue([]);
  vi.spyOn(api, 'ensureChief').mockResolvedValue(chief);
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={element} />
        <Route path="/chat/:id" element={<Destination />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Chief of Staff entry points', () => {
  it('keeps a Home draft when the selected chief already has a chat running', async () => {
    workspace([chief]);
    const input = await screen.findByPlaceholderText(/Give your chief/);
    act(() => applyActivityFrame({ agentId: CHIEF_ID, status: 'streaming', chatSessionId: 'busy' }));
    fireEvent.change(input, { target: { value: 'Next task' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByPlaceholderText(/Give your chief/).value).toBe('Next task');
    act(() => applyActivityFrame({ agentId: CHIEF_ID, status: 'idle' }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('/chat/' + CHIEF_ID + ' Next task')).toBeTruthy();
  });
  it('prioritizes tool-capable local models and excludes unavailable suggestions', () => {
    expect(chiefModels(models).map(m => m.id)).toEqual(['local', 'unknown', 'openai/live']);
  });

  it('sends the Home prompt to a newly provisioned chief without requiring any coworkers', async () => {
    workspace([]);
    const picker = await screen.findByLabelText('Chief of Staff model');
    expect(picker.value).toBe('local');
    fireEvent.change(picker, { target: { value: 'openai/live' } });
    const input = screen.getByPlaceholderText(/Give your chief/);
    fireEvent.change(input, { target: { value: 'Plan the launch' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('/chat/' + CHIEF_ID + ' Plan the launch')).toBeTruthy();
    expect(api.ensureChief).toHaveBeenCalledWith('openai/live');
  });

  it('defaults to the chief while allowing direct chats with individual coworkers', async () => {
    workspace([editor, chief]);
    const button = await screen.findByRole('button', { name: 'Editor', pressed: false });
    const input = screen.getByPlaceholderText(/Give your chief/);
    fireEvent.click(button);
    fireEvent.change(input, { target: { value: 'Review this' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('/chat/editor Review this')).toBeTruthy();
    expect(api.ensureChief).not.toHaveBeenCalled();
  });

  it('pins the chief once in the sidebar and reopens the same chat identity', async () => {
    vi.spyOn(api, 'getSessions').mockResolvedValue([{ id: 'latest' }, { id: 'older' }]);
    workspace([editor, chief], <CoworkerSidebar />);
    await screen.findByText('Editor');
    fireEvent.click(screen.getByText('Chief of Staff'));
    expect(await screen.findByText('/chat/' + CHIEF_ID + ' latest')).toBeTruthy();
    expect(api.ensureChief).not.toHaveBeenCalled();
  });

  it('surfaces active parallel Chief of Staff jobs in real time in the sidebar and dashboard', async () => {
    workspace([editor, chief], <><CoworkerSidebar /><Dashboard /></>);
    await screen.findAllByText('Editor');

    act(() => {
      applyActivityFrame({
        type: 'activity_snapshot',
        active: [CHIEF_ID, editor.id],
        jobs: [
          {
            jobId: 'j1', agentId: editor.id, name: 'Editor', role: 'Copywriter',
            avatarColor: '#10b981', model: 'local', task: 'Polish launch announcement',
            temporary: false, parentId: CHIEF_ID, phase: 'tool', currentTool: 'web_search', startedAt: Date.now(),
          },
          {
            jobId: 'j2', agentId: null, name: 'Pricing Analyst', role: 'Pricing Analyst',
            avatarColor: '#8b5cf6', model: 'local', task: 'Compare competitor tiers',
            temporary: true, parentId: CHIEF_ID, phase: 'writing', currentTool: null, startedAt: Date.now(),
          },
        ],
      });
    });

    expect(screen.getByText('2 agents working…')).toBeTruthy();
    expect(screen.getByText('2 agents working in parallel')).toBeTruthy();
    expect(screen.getAllByText('Running web_search…').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Writing…').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Compare competitor tiers').length).toBeGreaterThan(0);

    // Finishing jobs clears the live activity banner and sidebar list cleanly.
    act(() => {
      applyActivityFrame({ type: 'job_end', jobId: 'j1' });
      applyActivityFrame({ type: 'job_end', jobId: 'j2' });
    });

    expect(screen.queryByText('2 agents working in parallel')).toBeNull();
    expect(screen.queryByText('2 agents working…')).toBeNull();
  });
});
