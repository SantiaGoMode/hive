// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AgentCard } from './AgentCard';
import { AgentEditor } from './AgentEditor';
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
});
