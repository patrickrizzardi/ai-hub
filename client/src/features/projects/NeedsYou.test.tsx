import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { childId, fakeSessionsServer, sessionEntry } from '../sessions/testServer';
import { fakeProjectsServer, joinHubs, ProjectsHarness } from './testServer';

afterEach(cleanup);

const failedRun = {
  state: 'idle',
  lastOutcome: 'failed',
  ownCostMicros: 0,
  subtreeCostMicros: 0,
} as const;

/** A Code Fixer the lead dispatched, whose last run failed: its lead reads that, not Chief. */
const failedSubAgent = sessionEntry('66666666-6666-4666-8666-666666666666', {
  ...failedRun,
  parentSessionId: childId,
  dispatched: true,
});

/** A session Chief started himself in the same project, whose last run failed. */
const failedTopLevel = sessionEntry('55555555-5555-4555-8555-555555555555', {
  ...failedRun,
  title: 'Chief’s own failed session',
  // a tree shows while a session ran in the last half hour
  lastRunAt: new Date().toISOString(),
});

/** The header's state pill and every other status on the page, as their words. */
const statusPills = (): Array<string> =>
  screen.getAllByRole('status').map((pill) => pill.textContent);

const openProject = async (
  others: ReadonlyArray<ReturnType<typeof sessionEntry>>,
): Promise<{ row: HTMLElement; sessionsTab: HTMLElement }> => {
  const transport = joinHubs(fakeProjectsServer(), fakeSessionsServer({}, { others }));
  render(<ProjectsHarness transport={transport} entry="/projects/1" />);
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });
  const rail = within(screen.getByRole('region', { name: 'Projects' }));
  const row = await rail.findByRole('link', { name: /ai-hub/ });
  return { row, sessionsTab: screen.getByRole('tab', { name: /^Sessions/ }) };
};

// Medium tier (the needs-you count, one rule: Chief's own sessions). Catches: a dispatched
// sub-agent's failed run, which its lead handles, counting as "needs you" in the project header,
// the Sessions tab and the rail (card #851), while Chief's own failed session must still count.
test('a failed sub-agent under a working lead is not counted as needing you; Chief’s own failed session is', async () => {
  const quiet = await openProject([failedSubAgent]);
  expect(await within(quiet.row).findByText(/running/)).toBeDefined();
  expect(quiet.row.textContent).not.toContain('need you');
  expect(quiet.sessionsTab.textContent).not.toContain('need you');
  expect(screen.getByText(/need a look/).textContent).toBe('0 need a look');
  expect(statusPills()).not.toContain('Needs you');
  cleanup();

  const asked = await openProject([failedSubAgent, failedTopLevel]);
  expect(await within(asked.row).findByText(/^1 need you/)).toBeDefined();
  expect(asked.sessionsTab.textContent).toContain('1 need you');
  expect(statusPills()).toContain('Needs you');
  expect(screen.getByText(/needs a look/).textContent).toBe('1 needs a look');
});
