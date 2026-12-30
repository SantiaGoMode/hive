// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ChatPage } from './ChatPage';
import { api } from '../lib/api';

vi.mock('../components/chat/ChatWindow', () => ({
  ChatWindow: ({ initialPrompt, initialSessionId }) => <div>{initialPrompt || initialSessionId}</div>,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('does not replace a Home prompt with an old thread while the chief loads', async () => {
  const profile = Promise.withResolvers();
  vi.spyOn(api, 'getAgent').mockReturnValue(profile.promise);
  vi.spyOn(api, 'getSessions').mockResolvedValue([{ id: 'old' }]);
  vi.spyOn(api, 'getSession').mockResolvedValue({ messages: [] });
  render(
    <MemoryRouter initialEntries={[{ pathname: '/chat/chief-of-staff', state: { initialPrompt: 'Fresh task' } }]}>
      <Routes><Route path="/chat/:agentId" element={<ChatPage />} /></Routes>
    </MemoryRouter>,
  );
  profile.resolve({ id: 'chief-of-staff', name: 'Chief of Staff', model: 'local' });
  expect(await screen.findByText('Fresh task')).toBeTruthy();
  expect(api.getSessions).not.toHaveBeenCalled();
});
