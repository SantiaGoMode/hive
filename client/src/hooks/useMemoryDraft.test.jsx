// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CoworkerProfileView } from '../components/agents/CoworkerProfileView';
import { api } from '../lib/api';
import { useMemoryDraft } from './useMemoryDraft';

vi.mock('../stores/toastStore', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('preserves a profile draft across initial load, metrics refresh and session saves', async () => {
  const first = Promise.withResolvers();
  vi.spyOn(api, 'getAgentStats').mockResolvedValue({});
  vi.spyOn(api, 'getAllModels').mockResolvedValue({});
  vi.spyOn(api, 'getAgentMemory').mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ content: 'New session notes' })
    .mockResolvedValueOnce({ content: 'Latest notes' })
    .mockResolvedValueOnce({ content: 'Clean refresh' });
  vi.spyOn(api, 'updateAgentMemory').mockResolvedValue({});
  render(<MemoryRouter><CoworkerProfileView agent={{ id: 'a', name: 'Avery', tools: [] }} /></MemoryRouter>);
  const field = screen.getByPlaceholderText(/Durable facts/);
  const save = screen.getByRole('button', { name: 'Save Memory' });
  fireEvent.change(field, { target: { value: 'Draft' } });
  await act(async () => first.resolve({ content: 'On disk' }));
  expect(field.value).toBe('Draft');
  expect(save.disabled).toBe(false);

  const refresh = () => act(async () => {
    window.dispatchEvent(new CustomEvent('hive:session-saved', { detail: { agentId: 'a' } }));
  });
  await refresh();
  expect(field.value).toBe('Draft');
  await act(async () => { fireEvent.click(screen.getByTitle('Refresh metrics')); });
  expect(field.value).toBe('Draft');
  await act(async () => { fireEvent.click(save); });
  expect(api.updateAgentMemory).toHaveBeenCalledWith('a', 'Draft');
  expect(save.disabled).toBe(true);
  await refresh();
  expect(field.value).toBe('Clean refresh');
});

it('ignores stale reads after a newer read or a successful save', async () => {
  const older = Promise.withResolvers();
  const beforeSave = Promise.withResolvers();
  vi.spyOn(api, 'getAgentMemory').mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce('Latest').mockReturnValueOnce(beforeSave.promise);
  vi.spyOn(api, 'updateAgentMemory').mockResolvedValue({});
  const { result } = renderHook(() => useMemoryDraft('a'));
  act(() => { result.current.load(); });
  await act(() => result.current.load());
  await act(async () => older.resolve({ content: 'Outdated' }));
  expect(result.current.text).toBe('Latest');
  act(() => { result.current.load(); result.current.edit(''); });
  await act(() => result.current.save());
  await act(async () => beforeSave.resolve({ content: 'Old' }));
  expect(result.current.text).toBe('');
  expect(result.current.dirty).toBe(false);
});

it('keeps edits made during a write and allows a failed save to be retried', async () => {
  const pending = Promise.withResolvers();
  vi.spyOn(api, 'updateAgentMemory').mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce({});
  const { result } = renderHook(() => useMemoryDraft('a'));
  act(() => result.current.edit('Submitted'));
  act(() => { result.current.save(); });
  act(() => result.current.edit('Started next edit'));
  await act(async () => pending.resolve({}));
  expect(result.current.saved).toBe('Submitted');
  expect(result.current.dirty).toBe(true);
  await act(() => result.current.save());
  expect(result.current.text).toBe('Started next edit');
  expect(result.current.dirty).toBe(true);
  await act(() => result.current.save());
  expect(result.current.dirty).toBe(false);
});

it('preserves an intentional empty draft through refresh and read errors', async () => {
  vi.spyOn(api, 'getAgentMemory').mockResolvedValueOnce('Original')
    .mockResolvedValueOnce('Updated').mockRejectedValueOnce(new Error('Offline'));
  const { result } = renderHook(() => useMemoryDraft('a'));
  await act(() => result.current.load());
  act(() => result.current.edit(''));
  await act(() => result.current.load());
  await act(() => result.current.load());
  expect(result.current.text).toBe('');
  expect(result.current.saved).toBe('Updated');
  expect(result.current.dirty).toBe(true);
});

it('keeps later typing when a confirmed reload completes', async () => {
  const pending = Promise.withResolvers();
  vi.spyOn(api, 'getAgentMemory').mockReturnValueOnce(pending.promise);
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { result } = renderHook(() => useMemoryDraft('a'));
  act(() => result.current.edit('Before'));
  act(() => { result.current.reload(); });
  expect(api.getAgentMemory).not.toHaveBeenCalled();
  act(() => { result.current.reload(); });
  act(() => result.current.edit('After'));
  await act(async () => pending.resolve({ content: 'On disk' }));
  expect(result.current.text).toBe('After');
  expect(result.current.saved).toBe('On disk');
});

it('isolates edits and outstanding requests when switching coworkers', async () => {
  const pending = Promise.withResolvers();
  vi.spyOn(api, 'getAgentMemory').mockReturnValueOnce(pending.promise).mockResolvedValueOnce('B notes');
  const { result, rerender } = renderHook(id => useMemoryDraft(id), { initialProps: 'a' });
  act(() => { result.current.load(); result.current.edit('A draft'); });
  rerender('b');
  expect(result.current.text).toBe('');
  await act(() => result.current.load());
  await act(async () => pending.resolve('A notes'));
  expect(result.current.text).toBe('B notes');
  expect(result.current.dirty).toBe(false);
});
