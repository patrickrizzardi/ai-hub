import type { RenderResult } from '@testing-library/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import type { SessionTreeEntry } from './api/types';
import { AgentPane } from './components/AgentPane';
import { HandOffProvider } from './handOffState';
import { createLiveStore } from './logic/liveStore';
import { fakeSessionsServer, HubHarness, rootId, sessionEntry } from './testServer';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const uuid = (nth: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(nth).padStart(12, '0')}`;

/** One row of the mixed tree: its name, its task and the fields that decide its filter. */
interface Agent {
  readonly name: string;
  readonly task: string;
  readonly parent: string | null;
  readonly over: Partial<SessionTreeEntry>;
}

const finished: Partial<SessionTreeEntry> = { state: 'idle', lastOutcome: 'finished' };

/**
 * The session's tree, root first. Every name and task is unique so a row reads as one option.
 *   Conductor (finished)
 *   ├ Architect (running)
 *   │ ├ Builder (running)
 *   │ └ Tester (finished)
 *   ├ Reviewer (finished)
 *   ├ Scout (asking its dispatcher)
 *   ├ Drafter (back brief waiting for approval)
 *   ├ Parker (paused)
 *   ├ Breaker (failed)
 *   └ Newcomer (never run)
 */
const mixedAgents: ReadonlyArray<Agent> = [
  { name: 'Conductor', task: 'Run the release', parent: null, over: finished },
  { name: 'Architect', task: 'Design the schema', parent: 'Conductor', over: {} },
  { name: 'Builder', task: 'Write the migration', parent: 'Architect', over: {} },
  { name: 'Tester', task: 'Check the rollback', parent: 'Architect', over: finished },
  { name: 'Reviewer', task: 'Read the diff', parent: 'Conductor', over: finished },
  {
    name: 'Scout',
    task: 'Map the callers',
    parent: 'Conductor',
    over: { state: 'waiting', asking: true },
  },
  {
    name: 'Drafter',
    task: 'Write the back brief',
    parent: 'Conductor',
    over: { ...finished, mode: 'brief' },
  },
  {
    name: 'Parker',
    task: 'Hold the deploy',
    parent: 'Conductor',
    over: { ...finished, pause: 'paused' },
  },
  {
    name: 'Breaker',
    task: 'Try the import',
    parent: 'Conductor',
    over: { state: 'idle', lastOutcome: 'failed' },
  },
  {
    name: 'Newcomer',
    task: 'Wait for a brief',
    parent: 'Conductor',
    over: { state: 'idle', lastOutcome: null },
  },
];

/** A tree where every agent has stopped, so nothing is running. */
const settledAgents: ReadonlyArray<Agent> = mixedAgents
  .filter((agent) => ['Conductor', 'Architect', 'Reviewer'].includes(agent.name))
  .map((agent) => ({ ...agent, over: finished }));

const treeOf = (agents: ReadonlyArray<Agent>): Array<SessionTreeEntry> => {
  const idOf = (name: string): string =>
    name === 'Conductor' ? rootId : uuid(agents.findIndex((agent) => agent.name === name));
  return agents.map((agent) =>
    sessionEntry(idOf(agent.name), {
      title: agent.task,
      parentSessionId: agent.parent === null ? null : idOf(agent.parent),
      ...agent.over,
    }),
  );
};

/** The pane on a tree, selected on the root, as the Sessions page mounts it. */
const renderPane = (agents: ReadonlyArray<Agent>): RenderResult => {
  const tree = treeOf(agents);
  const nameById = new Map(tree.map((entry, at) => [entry.id, agents[at]?.name ?? 'agent']));
  const [root] = tree;
  if (root === undefined) {
    throw new Error('the test tree has no root');
  }
  const server = fakeSessionsServer();
  const store = createLiveStore();
  const noop = (): void => undefined;
  return render(
    <HubHarness transport={server.transport} entry={`/sessions?id=${rootId}`}>
      <HandOffProvider>
        <AgentPane
          root={root}
          tree={tree}
          store={store}
          agentName={(session) => nameById.get(session.id) ?? 'agent'}
          selectedId={rootId}
          onSelect={noop}
          onSend={() => true}
          onStop={noop}
          onPause={noop}
          onResume={noop}
          onForceSend={noop}
        />
      </HandOffProvider>
    </HubHarness>,
  );
};

const rowOf = (name: string): HTMLElement =>
  within(screen.getByRole('listbox', { name: 'Agents' })).getByRole('option', {
    name: new RegExp(name),
  });

const shownRows = (): Array<string> =>
  within(screen.getByRole('listbox', { name: 'Agents' }))
    .getAllByRole('option')
    .map((row) => row.textContent);

/** The agents among `names` that have a row in the tree right now. */
const shown = (names: ReadonlyArray<string>): Array<string> =>
  names.filter((name) => shownRows().some((text) => text.includes(name)));

const everyone = mixedAgents.map((agent) => agent.name);
const filterChoice = (name: string): HTMLElement =>
  within(screen.getByRole('radiogroup', { name: 'Show agents' })).getByRole('radio', { name });

// Bug: the Agents panel's filter lists the wrong agents (a waiting, asking, paused or back-brief
// agent missing from Running, a never-run agent under Done, a failed one under Running), drops the
// parents that give a match its place in the tree or shows them as full rows, forgets the choice
// when the panel is opened again, or shows no hint when nothing matches (the empty Running state). Tier: Medium (a user flow
// through the real pane; the network is mocked at the injected fetch, as the page's other flow
// tests do, and the pane itself fetches nothing while the root is selected).
test('Running, Done and All pick the agents the contract names, keep the ancestors as context rows, and the choice is remembered, and an empty Running says so', async () => {
  const user = userEvent.setup();
  renderPane(mixedAgents);

  // starts on All with every agent listed
  expect(filterChoice('All').getAttribute('aria-checked')).toBe('true');
  expect(shown(everyone)).toEqual(everyone);

  // Running: everything not settled, and never the settled or never-run ones
  await user.click(filterChoice('Running'));
  expect(filterChoice('Running').getAttribute('aria-checked')).toBe('true');
  expect(shown(everyone)).toEqual([
    'Conductor', // the root always shows; here only as context
    'Architect',
    'Builder',
    'Scout', // asked its dispatcher
    'Drafter', // a back brief waiting for approval
    'Parker', // paused
  ]);
  // a matching row keeps its task and step; the root, shown only as context, is its name alone
  expect(rowOf('Builder').textContent).toContain('Write the migration');
  expect(rowOf('Conductor').textContent).not.toContain('Run the release');
  expect(rowOf('Conductor').textContent).not.toContain('Done');

  // Done: settled with an outcome; the parent of a done agent stays as context
  await user.click(filterChoice('Done'));
  expect(shown(everyone)).toEqual([
    'Conductor',
    'Architect', // running, kept only because Tester sits under it
    'Tester',
    'Reviewer',
    'Breaker',
  ]);
  expect(rowOf('Tester').textContent).toContain('Check the rollback');
  expect(rowOf('Architect').textContent).not.toContain('Design the schema');
  expect(rowOf('Architect').textContent).not.toContain('▸');

  // All: every agent, the never-run one included
  await user.click(filterChoice('All'));
  expect(shown(everyone)).toEqual(everyone);
  expect(rowOf('Newcomer').textContent).toContain('Wait for a brief');

  // the choice is written down, and a fresh mount reads it back
  await user.click(filterChoice('Running'));
  expect(window.localStorage.getItem('agentPane.filter')).toBe('running');
  cleanup();
  renderPane(mixedAgents);
  expect(filterChoice('Running').getAttribute('aria-checked')).toBe('true');
  expect(filterChoice('All').getAttribute('aria-checked')).toBe('false');
  expect(shown(everyone)).toEqual([
    'Conductor',
    'Architect',
    'Builder',
    'Scout',
    'Drafter',
    'Parker',
  ]);

  // the same remembered Running on a tree where everything has stopped: only the root remains, as
  // context, with the hint, and All brings the agents back
  cleanup();
  renderPane(settledAgents);
  expect(screen.getByText('Nothing is running. Choose All to see every agent.')).toBeDefined();
  expect(screen.queryByText('Nothing has finished yet. Choose All to see every agent.')).toBeNull();
  expect(shownRows()).toHaveLength(1);
  expect(rowOf('Conductor').textContent).not.toContain('Run the release');
  await user.click(filterChoice('All'));
  expect(screen.queryByText('Nothing is running. Choose All to see every agent.')).toBeNull();
  expect(shownRows()).toHaveLength(settledAgents.length);
});
