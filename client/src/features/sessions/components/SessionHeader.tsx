import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { PanelHeader } from '@/components/ui/Panel';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';

import type { Agent } from '../../library/api/types';
import { useTakeBack } from '../api/queries';
import type { SessionView, StaleItem } from '../api/types';
import { HandoverControls } from './HandoverControls';

const staleLine = (items: ReadonlyArray<StaleItem>): string =>
  items.length === 0
    ? 'something in its prompt'
    : items.map((item) => `${item.kind} ${item.name}`).join(', ');

/**
 * What the session runs on, as the owner decided: a session keeps the rules, runbooks and
 * definition it started with. The chip says so; once any of them is edited it turns amber and
 * names what changed.
 */
const PromptChip = ({ session }: { readonly session: SessionView }): ReactElement =>
  session.stale ? (
    <Tooltip
      content={`This session runs on the rules, runbooks and definition it started with. Edited since: ${staleLine(session.staleItems)}. A new session gets the edit.`}
    >
      <Badge tone="warn" tabIndex={0}>
        Outdated · {session.staleItems.length} edited
      </Badge>
    </Tooltip>
  ) : (
    <Tooltip content="A session keeps the rules, runbooks and definition it started with. An edit to them reaches only sessions started after it, and this chip turns amber when one has been edited.">
      <Badge tone="outline" tabIndex={0}>
        Prompt fixed at start
      </Badge>
    </Tooltip>
  );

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
}

/**
 * The open session's title and what it is: agent, project, model, whether it is running, its
 * prompt, and the hand-over control. A refused Take back shows its reason under the chips.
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
}: SessionHeaderProps): ReactElement => {
  const takeBack = useTakeBack();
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
        {live ? (
          <Badge tone="ok">
            <StatusDot status="ok" label="running" />
            {agentsRunning > 0
              ? `${agentsRunning} ${agentsRunning === 1 ? 'agent' : 'agents'} running`
              : 'streaming'}
          </Badge>
        ) : null}
        <PromptChip session={session} />
        {/* last in the wrapping row and pushed right, so a phone gives it a line of its own */}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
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
