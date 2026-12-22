import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { SessionView } from '../sessions/api/types';
import { createLiveStore } from '../sessions/logic/liveStore';
import type { OpenSession } from '../sessions/useOpenSession';
import type { MarkSource, SessionActions } from '../sessions/useSessionActions';
import type { ArtifactMark } from './api/types';
import { ChatSide } from './components/ChatSide';
import type { NameLookup } from './logic/nameLookup';
import { knownName } from './logic/nameLookup';
import { markRow } from './testRows';

const ARTIFACT_ID = '0b0f1d6e-1111-4a11-8a11-000000000001';
const RETIRED_SESSION_ID = '0b0f1d6e-4444-4a44-8a44-000000000001';

const retiredSession: SessionView = {
  id: RETIRED_SESSION_ID,
  agentId: 1,
  projectId: 1,
  title: 'Maker of the artifact',
  parentSessionId: null,
  contextTokens: null,
  contextWindow: null,
  mode: 'work',
  createdAt: '2026-12-21T12:00:00.000Z',
  updatedAt: '2026-12-21T12:00:00.000Z',
  state: 'idle',
  lastOutcome: 'finished',
  lastRunAt: '2026-12-21T12:00:00.000Z',
  runCount: 1,
  asking: false,
  askingOwner: false,
  agentsRunning: 0,
  active: false,
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  dispatched: false,
  verifiesTaskId: null,
  observes: null,
  hubVerifier: null,
  noProject: false,
  retired: true,
  replacedBySessionId: null,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
};

interface SendCall {
  readonly sessionId: string;
  readonly text: string;
  readonly marksFrom: MarkSource | undefined;
}

const actionsRecording = (calls: Array<SendCall>): SessionActions => ({
  problem: null,
  busy: () => false,
  send: (sessionId, text, _attached, marksFrom) => {
    calls.push({ sessionId, text, marksFrom });
    return true;
  },
  sendStuck: () => true,
  forceSend: () => undefined,
  stop: () => undefined,
  starting: { pending: false, problem: null },
  startSession: () => undefined,
  returned: () => ({ imageIds: [], fileIds: [] }) as never,
  takeReturned: () => ({ imageIds: [], fileIds: [] }) as never,
});

const noop = (): undefined => undefined;

const Chat = ({
  calls,
  marks = [],
  draft = 'Is this still right?',
  agent = knownName('Frontend Engineer'),
}: {
  readonly calls: Array<SendCall>;
  readonly marks?: ReadonlyArray<ArtifactMark>;
  readonly draft?: string;
  readonly agent?: NameLookup;
}): ReactElement => {
  const open: OpenSession = {
    session: retiredSession,
    entries: undefined,
    failure: null,
    follow: [RETIRED_SESSION_ID],
  };
  return (
    <TooltipProvider>
      <ChatSide
        source={{ artifactId: ARTIFACT_ID }}
        totalMarks={0}
        outsideMarks={0}
        unsentMarks={marks.filter((mark) => mark.change !== null).length}
        marks={marks}
        onSelectMark={noop}
        marksPanel={null}
        tab="chat"
        onTab={noop}
        sessions={[retiredSession]}
        madeBySessionId={RETIRED_SESSION_ID}
        sessionId={RETIRED_SESSION_ID}
        onPickSession={noop}
        open={open}
        store={createLiveStore()}
        actions={actionsRecording(calls)}
        agentName={() => agent}
        projectName={() => knownName('AI Hub')}
        draft={draft}
        onDraftChange={noop}
        share={null}
      />
    </TooltipProvider>
  );
};

afterEach(cleanup);

test('Medium: a plain send with no unsent marks names the artifact, so a retired chat starts fresh and is not revived', async () => {
  const calls: Array<SendCall> = [];
  render(<Chat calls={calls} />);
  await userEvent.setup().click(screen.getByRole('button', { name: /^Send/ }));
  expect(calls).toEqual([
    {
      sessionId: RETIRED_SESSION_ID,
      text: 'Is this still right?',
      marksFrom: { artifactId: ARTIFACT_ID },
    },
  ]);
});

test('Medium: the Send button counts new, changed and deleted marks and sends them with no message text, so a changed or deleted mark reaches the agent too', async () => {
  const calls: Array<SendCall> = [];
  render(
    <Chat
      calls={calls}
      draft=""
      marks={[
        markRow(1),
        markRow(2),
        markRow(3, { change: 'changed' }),
        markRow(4, { change: 'deleted', deletedAt: '2026-11-24T02:00:00.000Z' }),
        markRow(5, { change: null }),
      ]}
    />,
  );
  const send = screen.getByRole('button', { name: 'Send 2 new · 1 changed · 1 deleted' });
  expect(screen.getByText('4 changes')).toBeDefined();
  await userEvent.setup().click(send);
  expect(calls).toEqual([
    { sessionId: RETIRED_SESSION_ID, text: '', marksFrom: { artifactId: ARTIFACT_ID } },
  ]);
});

test('Medium: the session picker read a loading or failed agent list as "Unknown agent"; it says the agent is loading, or could not be loaded', () => {
  const { rerender } = render(<Chat calls={[]} agent={{ status: 'loading' }} />);
  expect(screen.getByRole('button', { name: /Chat with/ }).textContent).toContain(
    'Loading the agent…',
  );
  expect(screen.queryByText(/Unknown/)).toBeNull();

  rerender(<Chat calls={[]} agent={{ status: 'failed' }} />);
  expect(screen.getByRole('button', { name: /Chat with/ }).textContent).toContain(
    'Couldn’t load the agent',
  );
  expect(screen.queryByText(/Unknown/)).toBeNull();
});
