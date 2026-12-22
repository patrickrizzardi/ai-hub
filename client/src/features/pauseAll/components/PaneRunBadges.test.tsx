import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import type { PauseAllState } from '@shared/validation/PauseAll';

import { PaneRunBadges } from './PaneRunBadges';

afterEach(cleanup);

const askingId = '00000000-0000-4000-8000-000000000001';
const workingId = '00000000-0000-4000-8000-000000000002';
const idleLeadId = '00000000-0000-4000-8000-000000000003';
const otherProjectId = '00000000-0000-4000-8000-000000000004';

const state: PauseAllState = {
  allPaused: false,
  kind: null,
  pausedAt: null,
  toStop: 0,
  running: 3,
  runningIds: [askingId, workingId, otherProjectId],
  runningByProject: [],
  runningLeadIds: [],
  held: 0,
  sessions: [],
  pausedOwn: 0,
  ownPaused: [],
};

test('Medium: the Agents panel counts the sessions the server counts as running, not its rows by state (a question-waiting one was left out, an idle lead in)', () => {
  render(<PaneRunBadges treeSessionIds={[askingId, workingId, idleLeadId]} state={state} />);
  expect(screen.getByText(/2 running/)).toBeDefined();
});
