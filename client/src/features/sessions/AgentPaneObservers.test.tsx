import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { useState } from 'react';

import type { ObserverView, SessionTreeEntry } from './api/types';
import { AgentPane } from './components/AgentPane';
import { HandOffProvider } from './handOffState';
import { createLiveStore } from './logic/liveStore';
import { fakeSessionsServer, HubHarness, rootId, sessionEntry } from './testServer';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const observerSession = '99999999-9999-4999-8999-999999999999';
const firstRecon = '22222222-2222-4222-8222-222222222222';
const secondRecon = '33333333-3333-4333-8333-333333333333';

const securityReviewer: ObserverView = {
  sessionId: observerSession,
  agentId: 9,
  agentName: 'Security Reviewer',
  watches: [2],
  state: 'running',
  pause: 'none',
  hold: null,
  lastOutcome: null,
  lastRunAt: '2026-12-12T10:00:00.000Z',
  suggestions: 2,
  earlierSuggestions: 0,
};

const tree = (): Array<SessionTreeEntry> => [
  sessionEntry(rootId, { agentId: 1, title: 'Run the release', observers: [securityReviewer] }),
  sessionEntry(firstRecon, {
    agentId: 2,
    parentSessionId: rootId,
    title: 'Check the seccomp profile',
  }),
  sessionEntry(secondRecon, {
    agentId: 2,
    parentSessionId: rootId,
    title: 'Check the mounts',
    suggestionsReceived: 1,
  }),
  sessionEntry('44444444-4444-4444-8444-444444444444', {
    agentId: 3,
    parentSessionId: rootId,
    title: 'Plan the rollout',
  }),
];

const Pane = (): ReturnType<typeof HubHarness> => {
  const [selectedId, setSelectedId] = useState(rootId);
  const entries = tree();
  const [root] = entries;
  if (root === undefined) {
    throw new Error('the test tree has no root');
  }
  return (
    <HubHarness transport={fakeSessionsServer().transport} entry={`/sessions?id=${rootId}`}>
      <HandOffProvider>
        <AgentPane
          root={root}
          tree={entries}
          store={createLiveStore()}
          agentName={() => 'agent'}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onSend={() => true}
          onForceSend={() => undefined}
        />
      </HandOffProvider>
    </HubHarness>
  );
};

const marked = (): Array<string | null> =>
  within(screen.getByRole('listbox', { name: 'Agents' }))
    .getAllByRole('option')
    .map((row) => row.getAttribute('title'))
    .filter((title) => title !== null);

// Bug: Chief cannot see which agents an observer watches: the strip names the wrong agents, the
// tree marks stay on after the observer is deselected or never appear on hover, or the
// suggestion counts are missing from the rows. Tier: Medium (the pane's user flow; the network
// is mocked at the injected fetch, as the page's other flow tests do).
test('the strip names who the observer watches, hovering or selecting it marks those sessions in the tree, and leaving clears the marks', async () => {
  const user = userEvent.setup();
  render(<Pane />);

  const strip = screen.getByRole('listbox', { name: 'Observers of this tree' });
  const line = within(strip).getByRole('option', { name: /Security Reviewer/ });
  await within(line).findByText(/Watches recon/);
  expect(line.textContent).toContain('2 suggestions');
  expect(line.textContent).toContain('Looking');
  expect(screen.getByText('1 observer looking')).toBeDefined();
  expect(marked()).toEqual([]);
  expect(screen.getByText('1 suggestion')).toBeDefined();

  await user.hover(line);
  expect(marked()).toEqual(['Watched by Security Reviewer', 'Watched by Security Reviewer']);
  expect(line.textContent).toContain('2 marked below');
  await user.pointer({ target: document.body });
  expect(marked()).toEqual([]);

  await user.click(line);
  expect(line.getAttribute('aria-selected')).toBe('true');
  expect(marked()).toHaveLength(2);
});
