import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { BottomSheet } from '@/components/ui/BottomSheet';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { useAgentVerbDialog } from '../../agentControls/components/AgentVerbDialog';
import { verbPlanOf } from '../../agentControls/components/AgentVerbs';
import { HoldLockLine } from '../../agentControls/components/HoldStatus';
import type { Agent } from '../../library/api/types';
import { useTakeBack } from '../api/queries';
import type { SessionView } from '../api/types';
import { HandOffFailure } from '../components/HandOffControl';
import { useHandOffRequest } from '../handOffState';
import type { ContextFill } from '../logic/present';
import { SessionActionsSheet } from './SessionActionsSheet';
import type { StatusTone } from './statusLine';
import { statusLineOf } from './statusLine';

interface PhoneSessionHeaderProps {
  readonly session: SessionView;
  readonly agent: Agent | undefined;
  readonly agentName: string;
  readonly projectName: string;
  readonly handedToName: string;
  readonly live: boolean;
  readonly agentCount: number;
  readonly agentsRunning: number;
  readonly fill: ContextFill | null;
  readonly onBack: () => void;
  readonly agentsPane: ReactNode;
  readonly onOpenAgents: () => void;
  readonly viewRows: ReactNode;
}

const toneClasses: Record<StatusTone, string> = {
  run: 'text-acc',
  need: 'text-warn',
  fail: 'text-crit',
  idle: '',
};

const iconButton =
  'grid size-11 flex-none cursor-pointer place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-hover hover:text-fg';

const StopButton = ({
  session,
  live,
}: {
  readonly session: SessionView;
  readonly live: boolean;
}): ReactElement | null => {
  const dialog = useAgentVerbDialog();
  const plan = verbPlanOf(session, live);
  if (plan !== 'running' && plan !== 'pausing') {
    return null;
  }
  return (
    <>
      <button
        type="button"
        onClick={() => dialog.open('stop', session.id)}
        className="mx-1 inline-flex h-11 flex-none cursor-pointer items-center gap-1.5 rounded-control border border-warn-edge bg-transparent px-3 text-ui text-warn"
      >
        <span aria-hidden="true" className="size-[9px] rounded-[1px] bg-warn" />
        {plan === 'pausing' ? 'Stop now' : 'Stop'}
      </button>
      {dialog.dialog}
    </>
  );
};

export const PhoneSessionHeader = ({
  session,
  agent,
  agentName,
  projectName,
  handedToName,
  live,
  agentCount,
  agentsRunning,
  fill,
  onBack,
  agentsPane,
  onOpenAgents,
  viewRows,
}: PhoneSessionHeaderProps): ReactElement => {
  const [moreOpen, setMoreOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const now = useNow();
  const takeBack = useTakeBack();
  const handOff = useHandOffRequest(session);
  const status = statusLineOf(session, live, now);
  const title = session.title ?? 'Untitled session';
  return (
    <>
      <header className="relative flex-none border-b border-line-solid bg-rail">
        <div className="flex h-[52px] items-center gap-1 px-1">
          <button
            type="button"
            aria-label="Back to sessions"
            onClick={onBack}
            className={iconButton}
          >
            <Icon name="left" size={20} />
          </button>
          <button
            type="button"
            aria-label={`${title}. Session details and actions`}
            onClick={() => setMoreOpen(true)}
            className="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col justify-center rounded-control border-0 bg-transparent px-1 text-left hover:bg-hover"
          >
            <span className="truncate text-[length:clamp(15px,14.2px+0.3cqi,16px)] leading-[1.3] font-semibold">
              {title}
            </span>
            <span className="truncate text-small leading-[1.4] text-dim">
              <span className={cx(toneClasses[status.tone])}>{status.text}</span>
              {` · ${agentName} · ${projectName}`}
            </span>
          </button>
          <StopButton session={session} live={live} />
          <BottomSheet
            open={agentsOpen}
            onOpenChange={(next) => {
              if (next) {
                onOpenAgents();
              }
              setAgentsOpen(next);
            }}
            trigger={
              <button
                type="button"
                aria-label={`Agents: ${agentCount}, ${agentsRunning} running`}
                className="inline-flex h-11 flex-none cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 text-ui text-dim hover:bg-hover hover:text-fg"
              >
                <Icon name="agent" size={20} />
                <span className="font-mono text-fg">{agentCount}</span>
                {agentsRunning > 0 ? (
                  <span aria-hidden="true" className="size-1.5 rounded-round bg-acc" />
                ) : null}
              </button>
            }
            title={`Agents · ${agentCount}`}
            className="h-[88dvh]"
          >
            <div className="flex min-h-0 flex-1 flex-col">{agentsPane}</div>
          </BottomSheet>
          <SessionActionsSheet
            open={moreOpen}
            onOpenChange={setMoreOpen}
            trigger={
              <button type="button" aria-label="More session actions" className={iconButton}>
                <Icon name="more" size={20} />
              </button>
            }
            session={session}
            agent={agent}
            agentName={agentName}
            projectName={projectName}
            handedToName={handedToName}
            live={live}
            agentsRunning={agentsRunning}
            fill={fill}
            viewRows={viewRows}
            handOff={handOff}
            onTakeBack={() => takeBack.mutate(session.id)}
            takingBack={takeBack.isPending}
          />
        </div>
        {fill === null ? null : (
          <span
            aria-hidden="true"
            className={cx(
              'absolute bottom-[-1px] left-0 h-0.5',
              fill.percent >= 80 ? 'bg-warn' : 'bg-acc-dash',
            )}
            style={{ width: `${Math.min(100, fill.percent)}%` }}
          />
        )}
      </header>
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
        <div className="flex-none px-4 py-3">
          <InlineNotice tone="warn" boxed>
            {takeBack.error.message}
          </InlineNotice>
        </div>
      )}
    </>
  );
};
