import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, setSystemTime, test } from 'bun:test';

import { fakeSchedulerServer, jobRow, SchedulerHarness } from './testServer';

afterEach(() => {
  cleanup();
  setSystemTime();
});

setSystemTime(new Date('2025-11-29T16:00:00.000Z'));

const audit = jobRow(1, 'Dependency audit', { kind: 'daily', time: '07:30' });
const uptime = jobRow(2, 'Uptime check', { kind: 'hourly', minute: 15 });

const enabledPatches = (server: ReturnType<typeof fakeSchedulerServer>): Array<unknown> =>
  server.requests.filter((one) => one.method === 'PATCH').map((one) => one.body);

// Tier: Medium (the list row's switch, the network mocked at HTTP). Bugs caught: a row switch that
// opens the job instead of flipping it, a flip from the keyboard that does nothing, and the header
// and the list showing different states of one job.
test('a list row switch turns its job off and on, by click and by Space, without opening it', async () => {
  const server = fakeSchedulerServer([audit, uptime], []);
  const user = userEvent.setup();
  render(<SchedulerHarness transport={server.transport} />);

  const list = await screen.findByRole('list', { name: 'Jobs' });
  // the first job is open; the second is switched from the list while it stays closed
  const uptimeSwitch = within(list).getByRole('switch', { name: 'Uptime check' });
  expect(uptimeSwitch.getAttribute('aria-checked')).toBe('true');
  await user.click(uptimeSwitch);
  await waitFor(() => expect(uptimeSwitch.getAttribute('aria-checked')).toBe('false'));
  expect(enabledPatches(server)).toEqual([{ enabled: false }]);
  expect(server.requests.at(-1)?.path).toBe('/scheduled-jobs/2');
  expect(screen.getByRole('heading', { name: 'Dependency audit' })).toBeTruthy();
  expect(within(list).getByText(/^Off · Hourly/)).toBeTruthy();

  // Space on the focused switch turns it on again
  uptimeSwitch.focus();
  await user.keyboard(' ');
  await waitFor(() => expect(uptimeSwitch.getAttribute('aria-checked')).toBe('true'));
  expect(enabledPatches(server)).toEqual([{ enabled: false }, { enabled: true }]);
  expect(screen.getByRole('heading', { name: 'Dependency audit' })).toBeTruthy();

  // the open job's header switch and its row switch are the same state
  const auditRowSwitch = within(list).getByRole('switch', { name: 'Dependency audit' });
  await user.click(auditRowSwitch);
  await screen.findByText('No runs are planned. Run now still works.');
  expect(screen.getByRole('switch', { name: /^Off/ }).getAttribute('aria-checked')).toBe('false');
  expect(auditRowSwitch.getAttribute('aria-checked')).toBe('false');
});

// Tier: Medium. Bug caught: a refused change that snaps back silently, or shows in the header only,
// so the owner cannot tell from the list that the job was not changed.
test('a refused change leaves the job as it was and says why on its row and in the header', async () => {
  const server = fakeSchedulerServer([audit], []);
  const refusing = {
    ...server.transport,
    fetch: async (input: string, init?: RequestInit): Promise<Response> =>
      init?.method === 'PATCH'
        ? new Response(JSON.stringify({ error: 'The job is locked by another change.' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          })
        : server.transport.fetch(input, init),
  };
  const user = userEvent.setup();
  render(<SchedulerHarness transport={refusing} />);

  const list = await screen.findByRole('list', { name: 'Jobs' });
  const rowSwitch = within(list).getByRole('switch', { name: 'Dependency audit' });
  await user.click(rowSwitch);

  const alerts = await screen.findAllByRole('alert');
  expect(alerts.map((alert) => alert.textContent)).toEqual([
    'Not changed: The job is locked by another change.',
    '✕ Not changed: The job is locked by another change.',
  ]);
  expect(rowSwitch.getAttribute('aria-checked')).toBe('true');
  expect(within(list).getByRole('alert').textContent).toContain('The job is locked');
});
