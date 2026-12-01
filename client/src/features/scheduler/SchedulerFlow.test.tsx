import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, setSystemTime, test } from 'bun:test';

import { browserTimeZone } from '../usage/api/queries';
import { fakeSchedulerServer, jobRow, SchedulerHarness, settledRun } from './testServer';

afterEach(() => {
  cleanup();
  setSystemTime();
});

// Saturday 29 November 2025, 16:00 UTC
const saturday = new Date('2025-11-29T16:00:00.000Z');

const audit = jobRow(1, 'Dependency audit', { kind: 'daily', time: '07:30' });
const auditRuns = [
  settledRun(1, audit, { outcome: 'nothingFound', dueAt: '2025-11-26T07:30:00.000Z' }),
  settledRun(2, audit, { outcome: 'nothingFound', dueAt: '2025-11-27T07:30:00.000Z' }),
  settledRun(3, audit, {
    outcome: 'reportedFindings',
    dueAt: '2025-11-28T07:30:00.000Z',
    report: 'Two packages are a major version behind.',
    assumptions: ['Only the root package.json counts.'],
  }),
  settledRun(4, audit, { outcome: 'madeChanges', dueAt: '2025-11-29T07:30:00.000Z' }),
];

// Tier: Medium (the one flow test of the feature, the network mocked at HTTP). Bugs caught: the
// picker sending a different schedule or zone than the one the owner chose, the Next run line
// disagreeing with the hub, Run now or the switch not reaching the hub or the page, the By job
// table and History saying "wasted" for quiet runs or losing the three outcome counts, and an Inbox
// report that Done does not finish.
test('the owner makes a weekly job, runs it, switches it off, reads History and finishes an Inbox report', async () => {
  setSystemTime(saturday);
  const server = fakeSchedulerServer([audit], auditRuns);
  const user = userEvent.setup();
  render(<SchedulerHarness transport={server.transport} />);

  // a new job: name, agent, brief and a weekly schedule
  await user.click(await screen.findByRole('button', { name: 'New job' }));
  await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Release notes check');
  await user.click(screen.getByRole('combobox', { name: 'Agent' }));
  await user.click(await screen.findByRole('option', { name: 'recon' }));
  await user.type(
    screen.getByRole('textbox', { name: 'Brief' }),
    'Check that the release notes name every merged change.',
  );
  await user.click(screen.getByRole('radio', { name: 'Weekly' }));
  await user.click(screen.getByRole('button', { name: 'Thu' }));
  fireEvent.change(screen.getByLabelText('At'), { target: { value: '09:00' } });

  // the next run reads in words, from the hub's preview of the draft
  const nextRun = await screen.findByText('in 2 days · Mon 1 Dec 09:00');
  expect(nextRun.closest('[role="status"]')?.textContent).toContain('Next run');

  await user.click(screen.getByRole('button', { name: 'Create job' }));
  const jobs = await screen.findByRole('listbox', { name: 'Jobs' });
  await within(jobs).findByText('Release notes check');
  const created = server.requests.find(
    (one) => one.method === 'POST' && one.path === '/scheduled-jobs',
  );
  expect(created?.body).toMatchObject({
    name: 'Release notes check',
    agentId: 2,
    schedule: { kind: 'weekly', weekdays: [1, 4], time: '09:00' },
    timeZone: browserTimeZone(),
  });

  // Run now starts a run, and the job says it is running
  await user.click(await screen.findByRole('button', { name: 'Run now' }));
  await within(jobs).findByText('Running now');
  expect(server.requests.some((one) => one.path === '/scheduled-jobs/2/run-now')).toBe(true);

  // the switch turns the job off at once
  await user.click(screen.getByRole('switch', { name: 'On' }));
  await screen.findByText('No runs are planned. Run now still works.');
  expect(server.requests.filter((one) => one.method === 'PATCH').at(-1)?.body).toEqual({
    enabled: false,
  });

  // History: the per-job counts, titled by outcome, never "wasted"
  await user.click(screen.getByRole('tab', { name: 'History' }));
  const table = await screen.findByRole('table', { name: /By job/ });
  for (const title of ['Nothing found', 'Reported findings', 'Made changes']) {
    expect(within(table).getByRole('columnheader', { name: new RegExp(title) })).toBeTruthy();
  }
  const row = within(table).getByRole('row', { name: /Dependency audit/ });
  expect(
    within(row)
      .getAllByRole('cell')
      .map((cell) => cell.textContent),
  ).toContain('2');
  expect(document.body.textContent.toLowerCase()).not.toContain('wasted');

  // the Inbox shows the report as a Scheduled job; Done moves it to Read
  await user.click(screen.getByRole('link', { name: /^Inbox/ }));
  const item = await screen.findByRole('option', { name: /Dependency audit.*Reported findings/ });
  expect(within(item).getByText('Scheduled job')).toBeTruthy();
  await user.click(item);
  await screen.findByText('Only the root package.json counts.');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Done' })).toBeNull());
  expect(server.requests.some((one) => one.method === 'POST' && one.path.endsWith('/read'))).toBe(
    true,
  );
});
