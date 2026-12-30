// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoomPage } from './RoomPage';
import {
  detectMentionQuery,
  buildMentionTag,
  insertMentionText,
  parseMentionedMembers,
} from '../lib/roomMentions';
import { api } from '../lib/api';

afterEach(() => {
  cleanup();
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
