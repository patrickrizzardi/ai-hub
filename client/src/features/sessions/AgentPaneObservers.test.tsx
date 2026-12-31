import type { QueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { useState } from 'react';

import { sessionKeys } from './api/keys';
import type { ObserverView, SessionTreeEntry, TranscriptEntry } from './api/types';
import { AgentPane } from './components/AgentPane';
import { HandOffProvider } from './handOffState';
import { createLiveStore } from './logic/liveStore';
import type { SessionsServer } from './testServer';
import { fakeSessionsServer, HubHarness, rootId, sessionEntry } from './testServer';
import { testQueryClient } from '@/test/kit';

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
    title: 'Check the mounts for card #2239',
    suggestionsReceived: 1,
  }),
  sessionEntry('44444444-4444-4444-8444-444444444444', {
    agentId: 3,
    parentSessionId: rootId,
    title: 'Plan the rollout',
  }),
];

const suggestionWords = 'Check the mount flags before the seccomp profile.';

const observerTranscripts: Record<string, ReadonlyArray<TranscriptEntry>> = {
  [observerSession]: [
    {
      type: 'toolUse',
      index: 0,
      id: 'suggest-1',
      name: 'mcp__hub__suggest',
      label: 'suggest',
      startedAt: '2026-12-12T10:00:02Z',
    },
    {
      type: 'toolResult',
      index: 1,
      id: 'suggest-1',
      ok: true,
      output: `Suggestion sent to session ${secondRecon} (recon).`,
      durationMs: 5,
    },
  ],
  [secondRecon]: [
    {
      type: 'message',
      index: 0,
      role: 'user',
      text: `A suggestion from the observer Security Reviewer\n${suggestionWords}`,
      timestamp: '2026-12-12T10:00:03Z',
      midTurn: false,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
      from: { kind: 'session', sessionId: observerSession },
    },
  ],
};

const server = (transcripts = observerTranscripts): SessionsServer =>
  fakeSessionsServer(transcripts, {
    others: [sessionEntry(observerSession, { agentId: 9, title: 'Watch the release' })],
  });

const Pane = ({
  transport,
  client,
}: {
  readonly transport: SessionsServer['transport'];
  readonly client?: QueryClient;
}): ReturnType<typeof HubHarness> => {
  const [selectedId, setSelectedId] = useState(rootId);
  const entries = tree();
  const [root] = entries;
  if (root === undefined) {
    throw new Error('the test tree has no root');
  }
  return (
    <HubHarness
      transport={transport}
      entry={`/sessions?id=${rootId}`}
      {...(client === undefined ? {} : { client })}
    >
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
  render(<Pane transport={server().transport} />);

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

// Bug: the arrow keys move nothing in the strip, or move without previewing the observer's marks,
// or Enter does not open the observer, so an observer cannot be reached without a mouse. Tier: Medium.
test('the arrow keys highlight an observer and mark who it watches, and Enter opens it', async () => {
  const user = userEvent.setup();
  render(<Pane transport={server().transport} />);

  const strip = screen.getByRole('listbox', { name: 'Observers of this tree' });
  const line = within(strip).getByRole('option', { name: /Security Reviewer/ });
  for (let presses = 0; document.activeElement !== strip && presses < 20; presses += 1) {
    await user.tab();
  }
  expect(document.activeElement).toBe(strip);
  await user.keyboard('{ArrowDown}');
  expect(strip.getAttribute('aria-activedescendant')).toBe(line.id);
  expect(marked()).toEqual(['Watched by Security Reviewer', 'Watched by Security Reviewer']);

  await user.keyboard('{Enter}');
  expect(line.getAttribute('aria-selected')).toBe('true');
});

// Bug: opening an observer shows no suggestions, or shows the words of another suggestion, or loses
// the agent and card it went to, so Chief cannot read what the observer told whom. Tier: Medium.
test('opening an observer shows its suggestion with who it went to, their card and the words sent', async () => {
  const user = userEvent.setup();
  render(<Pane transport={server().transport} />);

  const strip = screen.getByRole('listbox', { name: 'Observers of this tree' });
  await user.click(within(strip).getByRole('option', { name: /Security Reviewer/ }));

  expect(await screen.findByText('observer')).toBeDefined();
  const header = await screen.findByText(/Suggested to/);
  expect(header.textContent).toBe('Suggested to recon · card #2239');
  expect(await screen.findByText(suggestionWords)).toBeDefined();
});

test('Medium: opening an observer reads one full transcript per suggested session instead of one suggestion-texts request', async () => {
  const user = userEvent.setup();
  const hub = server();
  render(<Pane transport={hub.transport} />);

  const strip = screen.getByRole('listbox', { name: 'Observers of this tree' });
  await user.click(within(strip).getByRole('option', { name: /Security Reviewer/ }));
  expect(await screen.findByText(suggestionWords)).toBeDefined();

  const paths = hub.requests.map((request) => request.path);
  expect(
    paths.filter((path) => path === `/sessions/${observerSession}/suggestion-texts`),
  ).toHaveLength(1);
  expect(paths).not.toContain(`/sessions/${secondRecon}/messages`);
});

test('Medium: a new suggestion target blanks the texts already shown while its request is out', async () => {
  const user = userEvent.setup();
  const thirdRecon = '44444444-4444-4444-8444-444444444444';
  const newWords = 'Rotate the token before the release.';
  const transcripts: Record<string, ReadonlyArray<TranscriptEntry>> = { ...observerTranscripts };
  const hub = server(transcripts);
  let holdTextsRequests = false;
  let heldTextsRequests = 0;
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transport: SessionsServer['transport'] = {
    ...hub.transport,
    fetch: async (input, init) => {
      if (holdTextsRequests && input.includes('/suggestion-texts')) {
        heldTextsRequests += 1;
        await gate;
      }
      return hub.transport.fetch(input, init);
    },
  };
  const client = testQueryClient();
  render(<Pane transport={transport} client={client} />);
  const strip = screen.getByRole('listbox', { name: 'Observers of this tree' });
  await user.click(within(strip).getByRole('option', { name: /Security Reviewer/ }));
  expect(await screen.findByText(suggestionWords)).toBeDefined();

  holdTextsRequests = true;
  transcripts[observerSession] = [
    ...(observerTranscripts[observerSession] ?? []),
    {
      type: 'toolUse',
      index: 2,
      id: 'suggest-2',
      name: 'mcp__hub__suggest',
      label: 'suggest',
      startedAt: '2026-12-12T10:05:00Z',
    },
    {
      type: 'toolResult',
      index: 3,
      id: 'suggest-2',
      ok: true,
      output: `Suggestion sent to session ${thirdRecon} (recon).`,
      durationMs: 5,
    },
  ];
  transcripts[thirdRecon] = [
    {
      type: 'message',
      index: 0,
      role: 'user',
      text: `A suggestion from the observer Security Reviewer\n${newWords}`,
      timestamp: '2026-12-12T10:05:01Z',
      midTurn: false,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
      from: { kind: 'session', sessionId: observerSession },
    },
  ];
  await act(async () => {
    await client.invalidateQueries({ queryKey: sessionKeys.transcript(observerSession) });
  });
  await waitFor(() => expect(heldTextsRequests).toBe(1));
  expect(screen.getByText(suggestionWords)).toBeDefined();

  release();
  expect(await screen.findByText(newWords)).toBeDefined();
  expect(screen.getByText(suggestionWords)).toBeDefined();
});
