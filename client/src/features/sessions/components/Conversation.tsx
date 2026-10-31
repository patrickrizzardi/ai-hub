import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Composer } from '@/components/ui/Composer';
import { InlineNotice } from '@/components/ui/InlineNotice';

import type { Agent } from '../../library/api/types';
import type { SessionTreeEntry, SessionView } from '../api/types';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import type { SessionActions } from '../useSessionActions';
import { PauseControls } from './PauseControls';
import { SessionHeader } from './SessionHeader';
import { SessionStream } from './SessionStream';

interface ConversationProps {
  readonly session: SessionView;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly actions: SessionActions;
  readonly agent: Agent | undefined;
  readonly agentName: (session: SessionView) => string;
  readonly projectName: string;
  /** The agent this session is handed to, for the header's tag. */
  readonly handedToName: string;
  /** Every session the page knows, for the hand-over dialog. */
  readonly known: ReadonlyArray<SessionView>;
  readonly selectedAgentId: string;
  readonly onSelectAgent: (id: string) => void;
}

/** The middle: the session's title and what it is, its chat, and the box to message its agent. */
export const Conversation = ({
  session,
  tree,
  store,
  actions,
  agent,
  agentName,
  projectName,
  handedToName,
  known,
  selectedAgentId,
  onSelectAgent,
}: ConversationProps): ReactElement => {
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const live = useLiveSession(store, session.id);
  const name = agentName(session);
  const draft = drafts[session.id] ?? '';
  const below = tree.filter((entry) => entry.id !== session.id && entry.state !== 'idle').length;
  return (
    <>
      <SessionHeader
        key={`header-${session.id}`}
        session={session}
        agent={agent}
        agentName={name}
        projectName={projectName}
        agentsRunning={below}
        live={session.state !== 'idle' || live.open}
        handedToName={handedToName}
        known={known}
      />
      <SessionStream
        key={session.id}
        session={session}
        tree={tree}
        store={store}
        agentName={agentName}
        selectedAgentId={selectedAgentId}
        onSelectAgent={onSelectAgent}
        onForceSend={(item) => actions.forceSend(session.id, item)}
      />
      {actions.problem === null ? null : (
        <div className="mx-auto w-full max-w-[760px] flex-none px-4">
          <InlineNotice tone="warn" boxed>
            {actions.problem}
          </InlineNotice>
        </div>
      )}
      <Composer
        label={`Message ${name}`}
        placeholder={`Message ${name}. It reaches the running turn without stopping it.`}
        value={draft}
        onValueChange={(next) => setDrafts({ ...drafts, [session.id]: next })}
        onSend={() => {
          if (actions.send(session.id, draft)) {
            setDrafts({ ...drafts, [session.id]: '' });
          }
        }}
        {...(actions.busy(session.id) ? { onStop: () => actions.stop(session.id) } : {})}
        actions={
          <PauseControls
            session={session}
            active={session.state !== 'idle' || live.open}
            onPause={() => actions.pause(session.id)}
            onResume={() => actions.resume(session.id)}
            size="md"
          />
        }
        chips={
          <>
            <Badge tone="accent">{name}</Badge>
            {agent === undefined ? null : (
              <>
                <Badge>{agent.defaultModel}</Badge>
                <Badge>effort {agent.defaultEffort}</Badge>
              </>
            )}
            <Badge>{projectName}</Badge>
          </>
        }
      />
    </>
  );
};
