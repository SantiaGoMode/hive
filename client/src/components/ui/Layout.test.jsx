// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Link } from 'react-router-dom';
import { Layout } from './Layout';
import { useActivityStore } from '../../stores/activityStore';

vi.mock('./CoworkerSidebar', () => ({
  CoworkerSidebar: () => <aside><Link to="/chat/avery">Avery</Link></aside>,
}));

let sockets;
beforeEach(() => {
  sockets = [];
  vi.stubGlobal('WebSocket', class {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      sockets.push(this);
    }
    close = vi.fn();
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  useActivityStore.setState(useActivityStore.getInitialState());
});

it('streams active chats and background saves for the lifetime of the app shell', () => {
  vi.useFakeTimers();
  sessionStorage.setItem('hive.authToken', 'test');
  const saved = vi.fn();
  window.addEventListener('hive:session-saved', saved, { once: true });
  const frames = [
    { type: 'activity_snapshot', active: ['avery', 'robin'], chats: { avery: 'thread' } },
    { type: 'session_saved', agentId: 'robin', sessionId: 'report' },
  ];
  const { unmount } = render(<MemoryRouter><Layout>Home</Layout></MemoryRouter>);
  expect(sockets[0].url).toMatch(/\/ws\/activity$/);
  expect(sockets[0].protocols).toEqual(['hive-auth.dGVzdA']);
  for (const frame of frames) sockets[0].onmessage({ data: JSON.stringify(frame) });
  expect(saved).toHaveBeenCalledOnce();
  expect(saved.mock.calls[0][0].detail.agentId).toBe('robin');
  expect(useActivityStore.getState().chats).toEqual({ avery: 'thread' });
  expect(useActivityStore.getState().statuses.robin).toBe('streaming');
  sockets[0].onclose();
  vi.advanceTimersByTime(3000);
  expect(sockets).toHaveLength(2);
  unmount();
  expect(sockets[1].close).toHaveBeenCalledOnce();
  expect(sockets[1].onclose).toBeNull();
});

it('keeps narrow Home usable and dismisses the overlay after a chat selection', () => {
  vi.stubGlobal('innerWidth', 390);
  render(<MemoryRouter><Layout>Home</Layout></MemoryRouter>);
  expect(screen.queryByRole('complementary')).toBeNull();
  fireEvent.click(screen.getByLabelText('Show coworkers sidebar'));
  expect(screen.getByLabelText('Dismiss coworkers sidebar')).toBeTruthy();
  fireEvent.click(screen.getByText('Avery'));
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(screen.getByRole('main').hasAttribute('inert')).toBe(false);
});

it('keeps the desktop roster visible until the viewport narrows', () => {
  vi.stubGlobal('innerWidth', 1366);
  render(<MemoryRouter><Layout>Home</Layout></MemoryRouter>);
  expect(screen.getByRole('complementary')).toBeTruthy();
  vi.stubGlobal('innerWidth', 390);
  fireEvent(window, new Event('resize'));
  expect(screen.queryByRole('complementary')).toBeNull();
});
