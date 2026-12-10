import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { ItemId } from '@/components/ui/ItemId';
import { PanelHeader } from '@/components/ui/Panel';
import { WaitPulse } from '@/components/ui/QuestionCard';
import { StatusDot } from '@/components/ui/StatusDot';

import { AgentVerbs, verbPlanOf } from '../../agentControls/components/AgentVerbs';
import { HoldChip, HoldLockLine } from '../../agentControls/components/HoldStatus';
import type { Agent } from '../../library/api/types';
import { useEditSession, useTakeBack } from '../api/queries';
import type { SessionView } from '../api/types';
import { useHandingOffSince, useHandOffRequest } from '../handOffState';
import { HandOffControl, HandOffFailure } from './HandOffControl';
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
  /** Left of the title: the session's Contents menu, which the page hides while the outline shows. */
  readonly contents?: ReactNode;
  /** Among the header's buttons, before Rename: the session's Images button. */
  readonly images?: ReactNode;
  /** After Images: the session's PRs button. */
  readonly pulls?: ReactNode;
  /** After PRs: the session's Artifacts button. */
  readonly artifacts?: ReactNode;
  /** The session's context fill as the Agents pane shows it, for the Hand off confirm. */
  readonly contextText: string | null;
  /** The tool call its run has open, by name: what a pausing session is waiting for. */
  readonly openToolName?: string | null;
}

/** The run badge: running (with how many agents), idle, or none for a retired session that is not running. */
const RunStateBadge = ({
  live,
  retired,
  agentsRunning,
}: {
  readonly live: boolean;
  readonly retired: boolean;
  readonly agentsRunning: number;
}): ReactElement | null => {
  if (live) {
    return (
      <Badge tone="ok">
        <StatusDot status="ok" label="running" />
        {agentsRunning > 0
          ? `${agentsRunning} ${agentsRunning === 1 ? 'agent' : 'agents'} running`
          : 'streaming'}
      </Badge>
    );
  }
  if (retired) return null;
  return (
    <Badge>
      <StatusDot status="idle" pulse={false} label="idle" />
      Idle
    </Badge>
  );
};

/**
 * The open session's title and what it is: agent, project, model, the account its next turn runs
 * on (with the picker that pins it), whether it is running or waiting on your answer to its
 * question, its prompt, and the hand-over control. A refused Take back shows its reason under the chips.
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
  contents,
  images,
  pulls,
  artifacts,
  contextText,
  openToolName = null,
}: SessionHeaderProps): ReactElement => {
  const takeBack = useTakeBack();
  const edit = useEditSession();
  const handOff = useHandOffRequest(session);
  const handingOff = useHandingOffSince(session) !== null;
  const verbsShown = verbPlanOf(session, live) !== 'none' && session.replacedBySessionId === null;
  return (
    <>
      <PanelHeader
        size="page"
        {...(contents === undefined
          ? {}
          : {
              // the outline replaces the button once the chat area is 1,268px wide
              lead: <span className="flex-none @min-[1268px]/pane:hidden">{contents}</span>,
            })}
        title={session.title ?? 'Untitled session'}
        titleId={<ItemId id={session.id} kind="session" />}
        action={
          <span className="font-mono text-small text-dim">
            {session.runCount} {session.runCount === 1 ? 'run' : 'runs'}
          </span>
        }
      />
      <div className="flex flex-none flex-wrap gap-1.5 px-4 pb-2.5">
        <Badge tone="accent">{agentName}</Badge>
        <Badge>{projectName}</Badge>
        {agent === undefined ? null : (
          <Badge>
            {agent.defaultModel} · {agent.defaultEffort}
          </Badge>
        )}
        <SessionAccountPicker session={session} />
        {session.retired ? <Badge>Retired</Badge> : null}
        {session.replacedBySessionId === null ? null : <Badge>Handed off</Badge>}
      </div>
      <div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-4 pb-3">
        {session.askingOwner ? (
          // the agent stopped on a question to you: this replaces the running badge
          <span className="inline-flex items-center gap-1.5 rounded-chip border border-acc-hair bg-acc-wash px-1.5 py-1 font-mono text-micro leading-none font-medium whitespace-nowrap text-acc">
            <WaitPulse />
            Waiting on you
          </span>
        ) : null}
        {session.askingOwner || session.pause !== 'none' ? null : (
          <RunStateBadge live={live} retired={session.retired} agentsRunning={agentsRunning} />
        )}
        <HoldChip session={session} waitingFor={openToolName ?? session.openToolName} />
        {verbsShown ? (
          <>
            <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-sm:hidden" />
            <AgentVerbs session={session} active={live} stretch />
          </>
        ) : null}
        {/* last in the wrapping row and pushed right, so a phone gives it a line of its own */}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {images}
          {pulls}
          {artifacts}
          <SessionEditControls
            // a rename in progress belongs to the session it was started on
            key={session.id}
            session={session}
            onEdit={async (change) => edit.mutateAsync({ sessionId: session.id, ...change })}
            pending={edit.isPending}
            error={edit.error}
            held={handingOff}
          />
          {session.replacedBySessionId === null ? (
            <HandOffControl
              session={session}
              agentName={agentName}
              contextText={contextText}
              agentsRunning={agentsRunning}
              request={handOff}
              chipText="Handing off · writing its note"
            />
          ) : null}
          <HandoverControls
            session={session}
            handedToName={handedToName}
            known={known}
            onTakeBack={() => takeBack.mutate(session.id)}
            takingBack={takeBack.isPending}
            held={handingOff}
          />
        </span>
      </div>
      {session.pause === 'paused' ? (
        <div className="flex-none border-b border-line px-4 py-2.5">
          <HoldLockLine session={session} />
        </div>
      ) : null}
      {handOff.refusal === null ? null : (
        <div className="flex-none px-4 py-3">
          <HandOffFailure refusal={handOff.refusal} onRetry={handOff.send} />
        </div>
      )}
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
