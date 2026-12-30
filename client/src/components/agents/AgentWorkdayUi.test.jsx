// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AgentCard } from './AgentCard';
import { AgentEditor } from './AgentEditor';
import { CoworkerProfileView } from './CoworkerProfileView';
import { ChatWindow } from '../chat/ChatWindow';
import { api } from '../../lib/api';
import { useAgentStore } from '../../stores/agentStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Workday-for-Agents UI surfaces', () => {
  it('renders role, personality, and skill pills with overflow on AgentCard', () => {
    const agent = {
      id: 'a-1',
      name: 'Dana Whitfield',
      persona_role: 'Review Lead',
      personality: 'Decisive triager who reads the whole diff before assigning reviewers.',
      avatar_color: '#10b981',
      model: 'anthropic/claude-sonnet-4-6',
      skills: ['Code Review', 'Risk Sizing', 'Architecture', 'Security'],
    };

    render(
      <MemoryRouter>
        <AgentCard agent={agent} onEdit={vi.fn()} onDelete={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByText('Dana Whitfield')).toBeTruthy();
    expect(screen.getByText('Review Lead')).toBeTruthy();
    expect(screen.getByText(/Decisive triager/)).toBeTruthy();
    expect(screen.getByText('Code Review')).toBeTruthy();
    expect(screen.getByText('Risk Sizing')).toBeTruthy();
    expect(screen.getByText('Architecture')).toBeTruthy();
    expect(screen.getByText('+1')).toBeTruthy();
  });

  it('edits and saves personality on the AgentEditor Identity tab', async () => {
    const updateAgent = vi.fn().mockResolvedValue({});
    useAgentStore.setState({ updateAgent });
    vi.spyOn(api, 'getAllModels').mockResolvedValue({ ollama: [] });
    vi.spyOn(api, 'getMcpServers').mockResolvedValue([]);
    vi.spyOn(api, 'getSkills').mockResolvedValue({ skills: [] });

    const onClose = vi.fn();
    const agent = {
      id: 'a-2',
      name: 'Sam Patel',
      persona_role: 'Software Engineer',
      personality: 'Pragmatic builder.',
      model: 'anthropic/claude-sonnet-4-6',
      avatar_color: '#10b981',
      tools: ['memory'],
      skills: ['Debugging Methodology'],
      system_prompt: 'Build clean software.',
      temperature: 0.3,
      max_tokens: 4096,
      context_length: 32768,
    };

    render(<AgentEditor open onClose={onClose} agent={agent} />);

    const personalityBox = await screen.findByLabelText('Personality & Working Style');
    expect(personalityBox.value).toBe('Pragmatic builder.');

    fireEvent.change(personalityBox, { target: { value: 'Pragmatic builder who verifies with tests.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(updateAgent).toHaveBeenCalledWith(
        'a-2',
        expect.objectContaining({
          personality: 'Pragmatic builder who verifies with tests.',
        }),
      );
    });
  });

  it('displays role, personality, skills, and tool count in ChatWindow empty state', () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    const agent = {
      id: 'a-3',
      name: 'Iris Morgan',
      persona_role: 'Research Analyst',
      personality: 'Cites primary sources and flags thin evidence.',
      avatar_color: '#0ea5e9',
      model: 'openai/gpt-5',
      tools: ['web_search', 'memory'],
      skills: ['Web Research & Verification'],
    };

    render(<ChatWindow agent={agent} />);

    expect(screen.getByText('Iris Morgan')).toBeTruthy();
    expect(screen.getByText('Research Analyst')).toBeTruthy();
    expect(screen.getByText('Cites primary sources and flags thin evidence.')).toBeTruthy();
    expect(screen.getByText('Web Research & Verification')).toBeTruthy();
    expect(screen.getByText('2 tool groups enabled')).toBeTruthy();
  });

  it('renders Workday performance scorecard, rooms, and editable profile on CoworkerProfileView', async () => {
    vi.spyOn(api, 'getAgentStats').mockResolvedValue({
      total_sessions: 7,
      total_replies: 24,
      dm_replies: 18,
      room_replies: 6,
      total_tool_calls: 15,
      total_output_tokens: 4200,
      avg_tps: 42.5,
      schedules_count: 1,
      rooms: [{ id: 'r1', name: 'engineering', topic: 'PR reviews' }],
      recent_sessions: [{ id: 's1', title: 'Auth refactor', modified_at: Date.now(), user_message_count: 4 }],
    });
    vi.spyOn(api, 'getAgentMemory').mockResolvedValue({ content: 'Prefers concise diffs.' });
    vi.spyOn(api, 'getAllModels').mockResolvedValue({ ollama: [{ id: 'qwen3:8b', name: 'qwen3:8b' }] });

    const agent = {
      id: 'a-4',
      name: 'Sam Patel',
      persona_role: 'Software Engineer',
      personality: 'Pragmatic builder who verifies with tests.',
      avatar_color: '#10b981',
      model: 'qwen3:8b',
      tools: ['sandbox', 'memory'],
      skills: ['Debugging Methodology'],
    };

    render(
      <MemoryRouter>
        <CoworkerProfileView agent={agent} onOpenEditor={vi.fn()} onSelectSession={vi.fn()} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('42.5 tok/s')).toBeTruthy();
    expect(screen.getByLabelText('Assigned Model').value).toBe('qwen3:8b');
    expect(screen.getByText('24')).toBeTruthy();
    expect(screen.getByText('15')).toBeTruthy();
    expect(screen.getByText('engineering')).toBeTruthy();
    expect(screen.getByText('Auth refactor')).toBeTruthy();
    // Delete coworker action is directly accessible on the Profile view
    expect(screen.getByRole('button', { name: /Delete coworker/i })).toBeTruthy();
    // Never displays "Not started yet" when recent_sessions already exist
    expect(screen.queryByText('Not started yet')).toBeNull();
  });

  it('surfaces Sandbox and connected MCP servers directly under AgentEditor Tools tab', async () => {
    vi.spyOn(api, 'getAllModels').mockResolvedValue({ ollama: [] });
    vi.spyOn(api, 'getMcpServers').mockResolvedValue([
      { id: 'gh1', name: 'GitHub', connected: true, tool_count: 26, transport: 'stdio', command: 'npx', tool_names: ['list_issues'] },
    ]);
    vi.spyOn(api, 'getSkills').mockResolvedValue({ skills: [] });

    render(<AgentEditor open onClose={vi.fn()} agent={null} initialValues={{ model: 'gemma4:26b-mlx' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));

    expect(await screen.findByText('Sandbox & Workspace Files')).toBeTruthy();
    expect(await screen.findByText('GitHub')).toBeTruthy();
  });
});
