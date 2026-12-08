import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, jest, setSystemTime, test } from 'bun:test';

import { fakeSchedulerServer, jobRow, SchedulerHarness } from './testServer';

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setSystemTime();
});

setSystemTime(new Date('2025-11-29T16:00:00.000Z'));

const audit = jobRow(1, 'Dependency audit', { kind: 'daily', time: '07:30' });
const uptime = jobRow(2, 'Uptime check', { kind: 'hourly', minute: 15 });

const enabledPatches = (server: ReturnType<typeof fakeSchedulerServer>): Array<unknown> =>
  server.requests.filter((one) => one.method === 'PATCH').map((one) => one.body);

/** The fake hub, except that it refuses every on/off change. */
const refusingTransport = (
  server: ReturnType<typeof fakeSchedulerServer>,
): typeof server.transport => ({
  ...server.transport,
  fetch: async (input: string, init?: RequestInit): Promise<Response> =>
    init?.method === 'PATCH' && (init.body as string).includes('enabled')
      ? new Response(JSON.stringify({ error: 'The job is locked by another change.' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        })
      : server.transport.fetch(input, init),
});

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
  const user = userEvent.setup();
  render(<SchedulerHarness transport={refusingTransport(server)} />);

  const list = await screen.findByRole('list', { name: 'Jobs' });
  const rowSwitch = within(list).getByRole('switch', { name: 'Dependency audit' });
  await user.click(rowSwitch);

  // the open job: the header's alert is the one a screen reader gets, the row's line is only seen
  const alerts = await screen.findAllByRole('alert');
  expect(alerts.map((alert) => alert.textContent)).toEqual([
    '✕ Not changed: The job is locked by another change.',
  ]);
  expect(within(list).getByText(/Not changed: The job is locked/)).toBeTruthy();
  expect(rowSwitch.getAttribute('aria-checked')).toBe('true');
});

// Tier: Medium. Bug caught: a refusal on a job that is not open that no screen reader hears, since
// the row's visible line is hidden from them and its header is not on screen.
test('a refusal on a job that is not open is announced once, from its row', async () => {
  const server = fakeSchedulerServer([audit, uptime], []);
  const user = userEvent.setup();
  render(<SchedulerHarness transport={refusingTransport(server)} />);

  const list = await screen.findByRole('list', { name: 'Jobs' });
  await user.click(within(list).getByRole('switch', { name: 'Uptime check' }));

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Not changed: The job is locked by another change.');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

// Tier: Medium. Bug caught: a refusal kept in the mutation cache that outlives the job it was about,
// so a save made afterwards still shows "Not changed" for a flip the owner has long moved on from.
test('a refusal goes once the job is written again, here by a save from the editor', async () => {
  const server = fakeSchedulerServer([audit], []);
  const refusing = {
    ...server.transport,
    fetch: async (input: string, init?: RequestInit): Promise<Response> =>
      init?.method === 'PATCH' && (init.body as string).includes('enabled')
        ? new Response(JSON.stringify({ error: 'The job is locked by another change.' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          })
        : server.transport.fetch(input, init),
  };
  const user = userEvent.setup();
  render(<SchedulerHarness transport={refusing} />);

  const list = await screen.findByRole('list', { name: 'Jobs' });
  await user.click(within(list).getByRole('switch', { name: 'Dependency audit' }));
  await screen.findAllByRole('alert');

  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
    target: { value: 'Dependency audit, weekly' },
  });
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await within(list).findByText('Dependency audit, weekly');
  await waitFor(() => expect(screen.queryAllByRole('alert')).toEqual([]));
});

/** Moves the fake clock `ms` on, then lets the answers and renders it set off land. */
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

// Tier: Medium, on a fake clock (no real wait). Bugs caught: an optimistic flip (the switch moves
// before the hub answers), a second press sending a second PATCH while one is in flight, no sign of
// saving on the row, and the row's switch not dimming when the header's switch is the one pressed.
test('a change is not optimistic: the row waits for the hub, says "Turning off…" after a second', async () => {
  jest.useFakeTimers();
  const server = fakeSchedulerServer([audit], []);
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const slow = {
    ...server.transport,
    fetch: async (input: string, init?: RequestInit): Promise<Response> => {
      if (init?.method === 'PATCH') {
        await held;
      }
      return server.transport.fetch(input, init);
    },
  };
  render(<SchedulerHarness transport={slow} />);
  await tick(0);

  const list = screen.getByRole('list', { name: 'Jobs' });
  const rowSwitch = within(list).getByRole('switch', { name: 'Dependency audit' });
  // pressed from the header: the list row follows the same pending state
  fireEvent.click(screen.getByRole('switch', { name: 'On' }));
  await tick(0);
  expect(rowSwitch.getAttribute('aria-checked')).toBe('true');
  expect(rowSwitch.getAttribute('aria-disabled')).toBe('true');
  expect(within(list).queryByText('Turning off…')).toBeNull();

  await tick(1000);
  expect(within(list).getByText('Turning off…')).toBeTruthy();
  fireEvent.click(rowSwitch);
  await tick(0);
  expect(enabledPatches(server)).toEqual([]);

  answer();
  await tick(0);
  expect(enabledPatches(server)).toEqual([{ enabled: false }]);
  expect(rowSwitch.getAttribute('aria-checked')).toBe('false');
  expect(rowSwitch.getAttribute('aria-disabled')).toBeNull();
  expect(within(list).queryByText('Turning off…')).toBeNull();
});
