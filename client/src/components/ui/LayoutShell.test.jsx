// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Layout } from './Layout';
import { useAgentStore } from '../../stores/agentStore';
import { useRoomStore } from '../../stores/roomStore';
import { api } from '../../lib/api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_AGENTS = [
  { id: 'a1', name: 'Iris Morgan', persona_role: 'Research Analyst', avatar_color: '#0ea5e9', model: 'qwen3:8b' },
  { id: 'a2', name: 'Sam Patel', persona_role: 'Software Engineer', avatar_color: '#10b981', model: 'claude-sonnet-4-6' },
];

const SAMPLE_ROOMS = [
  { id: 'r1', name: 'engineering', topic: 'Architecture & PRs', members: SAMPLE_AGENTS, member_ids: ['a1', 'a2'] },
];

describe('OpenBot-style 2-tier Layout shell', () => {
  it('keeps the icon rail and coworkers sidebar visible on /chat/:agentId and loads active threads', async () => {
    useAgentStore.setState({ agents: SAMPLE_AGENTS, loading: false, fetchAgents: vi.fn() });
    useRoomStore.setState({ rooms: SAMPLE_ROOMS, loading: false, fetchRooms: vi.fn() });
    vi.spyOn(api, 'getSessions').mockResolvedValue([
      { id: 's1', title: 'Q4 architecture review', modified_at: Date.now(), user_message_count: 3 },
    ]);

    render(
      <MemoryRouter initialEntries={['/chat/a1']}>
        <Layout>
          <div>Chat body</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeTruthy();
    expect(screen.getByLabelText('Coworkers sidebar')).toBeTruthy();
    expect(screen.getByText('engineering')).toBeTruthy();
    expect(screen.getByText('Iris Morgan')).toBeTruthy();
    expect(screen.getByText('Sam Patel')).toBeTruthy();
    expect(screen.getByText('v2.2')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('Q4 architecture review')).toBeTruthy();
    });
  });

  it('keeps the 2-tier shell open on /room/:roomId group chat pages', () => {
    useAgentStore.setState({ agents: SAMPLE_AGENTS, loading: false, fetchAgents: vi.fn() });
    useRoomStore.setState({ rooms: SAMPLE_ROOMS, loading: false, fetchRooms: vi.fn() });

    render(
      <MemoryRouter initialEntries={['/room/r1']}>
        <Layout>
          <div>Room body</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeTruthy();
    expect(screen.getByLabelText('Coworkers sidebar')).toBeTruthy();
    expect(screen.getByText('engineering')).toBeTruthy();
  });

  it('toggles the coworkers sidebar via the rail button', () => {
    useAgentStore.setState({ agents: SAMPLE_AGENTS, loading: false, fetchAgents: vi.fn() });
    useRoomStore.setState({ rooms: [], loading: false, fetchRooms: vi.fn() });
    vi.spyOn(api, 'getSessions').mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/']}>
        <Layout>
          <div>Home body</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByLabelText('Coworkers sidebar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide coworkers sidebar' }));
    expect(screen.queryByLabelText('Coworkers sidebar')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show coworkers sidebar' }));
    expect(screen.getByLabelText('Coworkers sidebar')).toBeTruthy();
  });

  it('auto-collapses the coworkers sidebar on wide workspace routes like /colony', () => {
    useAgentStore.setState({ agents: SAMPLE_AGENTS, loading: false, fetchAgents: vi.fn() });
    useRoomStore.setState({ rooms: [], loading: false, fetchRooms: vi.fn() });

    render(
      <MemoryRouter initialEntries={['/colony']}>
        <Layout>
          <div>Colony workspace</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeTruthy();
    expect(screen.queryByLabelText('Coworkers sidebar')).toBeNull();
  });

  it('keeps the primary workspace rail focused on the 4 core surfaces', () => {
    useAgentStore.setState({ agents: SAMPLE_AGENTS, loading: false, fetchAgents: vi.fn() });
    useRoomStore.setState({ rooms: [], loading: false, fetchRooms: vi.fn() });

    render(
      <MemoryRouter initialEntries={['/']}>
        <Layout>
          <div>Home</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Home' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Automations' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Skills & MCP' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Pipelines' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Colony' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Staff' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Webhooks' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Models' })).toBeNull();
  });

  it('does not loop fetchAgents infinitely when the workspace has 0 coworkers', async () => {
    const fetchAgents = vi.fn().mockResolvedValue([]);
    useAgentStore.setState({ agents: [], loading: false, fetchAgents });
    useRoomStore.setState({ rooms: [], loading: false, fetchRooms: vi.fn() });

    render(
      <MemoryRouter initialEntries={['/']}>
        <Layout>
          <div>Empty workspace</div>
        </Layout>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(fetchAgents).toHaveBeenCalledTimes(1);
    });
  });
});
