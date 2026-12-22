import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { SessionView } from '../sessions/api/types';
import { createLiveStore } from '../sessions/logic/liveStore';
import type { OpenSession } from '../sessions/useOpenSession';
import type { MarkSource, SessionActions } from '../sessions/useSessionActions';
import { ChatSide } from './components/ChatSide';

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
  forceSend: () => undefined,
  stop: () => undefined,
  starting: { pending: false, problem: null },
  startSession: () => undefined,
  returned: () => ({ imageIds: [], fileIds: [] }) as never,
  takeReturned: () => ({ imageIds: [], fileIds: [] }) as never,
});

const noop = (): undefined => undefined;

const Chat = ({ calls }: { readonly calls: Array<SendCall> }): ReactElement => {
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
        unsentMarks={0}
        marks={[]}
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
        agentName={() => 'Frontend Engineer'}
        projectName={() => 'AI Hub'}
        draft="Is this still right?"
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
