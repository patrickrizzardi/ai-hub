import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { PanelHeader } from '@/components/ui/Panel';
import { StatusDot } from '@/components/ui/StatusDot';

import type { Agent } from '../../library/api/types';
import { useEditSession, useTakeBack } from '../api/queries';
import type { SessionView } from '../api/types';
import { HandoverControls } from './HandoverControls';
import { SessionAccountPicker } from './SessionAccountPicker';
import { SessionEditControls } from './SessionEditControls';

interface SessionHeaderProps {
  readonly session: SessionView;
  readonly agent: Agent | undefined;
  readonly agentName: string;
  readonly projectName: string;
  /** How many sessions below this one have a run open. */
  readonly agentsRunning: number;
  readonly live: boolean;
  /** The agent the session is handed to, for the tag; "an agent" when its row is not known. */
  readonly handedToName: string;
  /** Every session the page knows, which the hand-over dialog reads its receivers' ages from. */
  readonly known: ReadonlyArray<SessionView>;
  /** First among the header's buttons, before Rename: the session's Images button. */
  readonly images?: ReactNode;
}

/**
 * The open session's title and what it is: agent, project, model, the account its next turn runs
 * on (with the picker that pins it), whether it is running, its prompt, and the hand-over control. A refused Take back shows its reason under the chips.
 */
export const SessionHeader = ({
  session,
  agent,
  agentName,
  projectName,
  agentsRunning,
  live,
  handedToName,
  known,
  images,
}: SessionHeaderProps): ReactElement => {
  const takeBack = useTakeBack();
  const edit = useEditSession();
  return (
    <>
      <PanelHeader
        size="page"
        title={session.title ?? 'Untitled session'}
        action={
          <span className="font-mono text-small text-dim">
            {session.runCount} {session.runCount === 1 ? 'run' : 'runs'}
          </span>
        }
      />
      <div className="flex flex-none flex-wrap gap-1.5 border-b border-line px-4 pb-3">
        <Badge tone="accent">{agentName}</Badge>
        <Badge>{projectName}</Badge>
        {agent === undefined ? null : (
          <Badge>
            {agent.defaultModel} · {agent.defaultEffort}
          </Badge>
        )}
        <SessionAccountPicker session={session} />
        {session.retired ? <Badge>Retired</Badge> : null}
        {live ? (
          <Badge tone="ok">
            <StatusDot status="ok" label="running" />
            {agentsRunning > 0
              ? `${agentsRunning} ${agentsRunning === 1 ? 'agent' : 'agents'} running`
              : 'streaming'}
          </Badge>
        ) : null}
        {/* last in the wrapping row and pushed right, so a phone gives it a line of its own */}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {images}
          <SessionEditControls
            // a rename in progress belongs to the session it was started on
            key={session.id}
            session={session}
            onEdit={async (change) => edit.mutateAsync({ sessionId: session.id, ...change })}
            pending={edit.isPending}
            error={edit.error}
          />
          <HandoverControls
            session={session}
            handedToName={handedToName}
            known={known}
            onTakeBack={() => takeBack.mutate(session.id)}
            takingBack={takeBack.isPending}
          />
        </span>
      </div>
      {takeBack.error === null ? null : (
        <div className="flex-none px-4 pb-3">
          <InlineNotice tone="warn" boxed>
            {takeBack.error.message}
          </InlineNotice>
        </div>
      )}
    </>
  );
};
