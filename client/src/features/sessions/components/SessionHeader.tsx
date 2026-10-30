import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { PanelHeader } from '@/components/ui/Panel';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';

import type { Agent } from '../../library/api/types';
import type { SessionView, StaleItem } from '../api/types';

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
        Stale · {session.staleItems.length} edited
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
}

/** The open session's title and what it is: agent, project, model, whether it is running, its prompt. */
export const SessionHeader = ({
  session,
  agent,
  agentName,
  projectName,
  agentsRunning,
  live,
}: SessionHeaderProps): ReactElement => (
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
    </div>
  </>
);
