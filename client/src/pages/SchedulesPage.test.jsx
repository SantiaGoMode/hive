// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../lib/api';
import SchedulesPage from './SchedulesPage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const schedule = { id: 's1', label: 'Weekly brief', run_count: 1, last_run: 100, last_output: 'Old brief' };

async function openPage(active_status = null) {
  vi.useFakeTimers();
  for (const method of ['getAgents', 'getPipelines', 'getColonyTeams']) vi.spyOn(api, method).mockResolvedValue([]);
  vi.spyOn(api, 'getSchedules').mockResolvedValue([{ ...schedule, active_status }]);
  vi.spyOn(api, 'getSchedule');
  vi.spyOn(api, 'runScheduleNow').mockResolvedValue({ success: true });
  await act(async () => { render(<SchedulesPage />); });
  fireEvent.click(screen.getByLabelText('Schedule details'));
  return screen.getByTitle('Run now');
}

const advance = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('watches slow and retrying runs until the new output arrives, then stops polling', async () => {
  const run = await openPage();
  api.getSchedule
    .mockResolvedValueOnce({ ...schedule, active_status: 'running' })
    .mockResolvedValueOnce({ ...schedule, active_status: 'retry_wait' })
    .mockResolvedValue({ ...schedule, active_status: null, run_count: 2, last_run: 110, last_output: 'New brief' });
  await act(async () => { fireEvent.click(run); });
  await advance(3200);
  expect(run.disabled).toBe(true);
  expect(screen.getByText('Waiting to retry')).toBeTruthy();
  expect(screen.queryByText('OK')).toBeNull();
  await advance(1000);
  expect(run.disabled).toBe(false);
  expect(screen.getByText('2')).toBeTruthy();
  expect(screen.getByText('New brief')).toBeTruthy();
  expect(screen.queryByText('Old brief')).toBeNull();
  await advance(6000);
  expect(api.getSchedule).toHaveBeenCalledTimes(3);
});

it('resumes monitoring after navigation and displays a terminal failure', async () => {
  const run = await openPage('running');
  api.getSchedule.mockResolvedValue({ ...schedule, active_status: null, last_error: 'Worker failed' });
  expect(run.disabled).toBe(true);
  await advance(1500);
  expect(run.disabled).toBe(false);
  expect(screen.getByText('Worker failed')).toBeTruthy();
  expect(api.runScheduleNow).not.toHaveBeenCalled();
});

it('cancels pending status checks on unmount', async () => {
  await openPage('queued');
  cleanup();
  await advance(5000);
  expect(api.getSchedule).not.toHaveBeenCalled();
});
