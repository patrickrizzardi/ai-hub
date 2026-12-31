import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { ItemId } from '@/components/ui/ItemId';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { HoldVerbRows, KillVerbRow } from '../../agentControls/components/AgentVerbRows';
import { verbPlanOf } from '../../agentControls/components/AgentVerbs';
import type { Agent } from '../../library/api/types';
import { useEditSession } from '../api/queries';
import type { SessionView } from '../api/types';
import { useChecklist } from '../checklist/api';
import { HandOffControl } from '../components/HandOffControl';
import { HandoverControls } from '../components/HandoverControls';
import { SessionAccountPicker } from '../components/SessionAccountPicker';
import { SessionEditControls } from '../components/SessionEditControls';
import type { HandOffRequest } from '../handOffState';
import { useHandingOffSince } from '../handOffState';
import type { ContextFill } from '../logic/present';
import { contextLabel } from '../logic/present';

interface SessionActionsSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: ReactElement;
  readonly session: SessionView;
  readonly agent: Agent | undefined;
  readonly agentName: string;
  readonly projectName: string;
  readonly handedToName: string;
  readonly live: boolean;
  readonly agentsRunning: number;
  readonly fill: ContextFill | null;
  readonly viewRows: ReactNode;
  readonly handOff: HandOffRequest;
  readonly onTakeBack: () => void;
  readonly takingBack: boolean;
}

const Section = ({ children }: { readonly children: string }): ReactElement => (
  <h3 className="m-0 px-4 pt-3 pb-1 text-small font-normal text-faint">{children}</h3>
);

const ChecklistRow = ({ sessionId }: { readonly sessionId: string }): ReactElement | null => {
  const checklist = useChecklist(sessionId);
  if (checklist.data === undefined) {
    return null;
  }
  const { items } = checklist.data;
  const done = items.filter((item) => item.status === 'done').length;
  return (
    <div className="flex min-h-12 items-center gap-3 border-t border-line px-4 text-ui text-fg">
      <span className="grid size-[18px] flex-none place-items-center text-dim">
        <Icon name="check" size={18} />
      </span>
      Checklist
      <span className="ml-auto font-mono text-small text-dim">
        {items.length === 0 ? 'nothing yet' : `${done} of ${items.length}`}
      </span>
    </div>
  );
};

export const SessionActionsSheet = ({
  open,
  onOpenChange,
  trigger,
  session,
  agent,
  agentName,
  projectName,
  handedToName,
  live,
  agentsRunning,
  fill,
  viewRows,
  handOff,
  onTakeBack,
  takingBack,
}: SessionActionsSheetProps): ReactElement => {
  const edit = useEditSession();
  const handingOff = useHandingOffSince(session) !== null;
  const verbsShown = verbPlanOf(session, live) !== 'none' && session.replacedBySessionId === null;
  const editSession = async (change: {
    title?: string;
    retired?: boolean;
    agentId?: number;
  }): Promise<unknown> => edit.mutateAsync({ sessionId: session.id, ...change });
  const editProps = {
    session,
    onEdit: editSession,
    pending: edit.isPending,
    error: edit.error,
    held: handingOff,
    row: true,
  } as const;
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      title={session.title ?? 'Untitled session'}
      className="max-h-[calc(100dvh-40px)]"
    >
      <div className="relative min-h-0 flex-1 overflow-y-auto pb-4">
        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3 text-small text-dim">
          <Badge tone="accent">{agentName}</Badge>
          {agent === undefined ? null : (
            <Badge>
              {agent.defaultModel} · {agent.defaultEffort}
            </Badge>
          )}
          <Badge>{projectName}</Badge>
          <SessionAccountPicker session={session} />
          {session.retired ? <Badge>Retired</Badge> : null}
          {session.replacedBySessionId === null ? null : <Badge>Handed off</Badge>}
          <ItemId id={session.id} kind="session" />
        </div>
        {fill === null ? null : (
          <div className="px-4 pb-3 text-small text-dim">
            Context <span className="font-mono text-fg">{contextLabel(fill)}</span>
            <div className="relative mt-1.5 h-1 rounded-chip bg-surface-3">
              <i
                className={cx(
                  'absolute inset-y-0 left-0 rounded-chip',
                  fill.percent >= 80 ? 'bg-warn' : 'bg-acc',
                )}
                style={{ width: `${Math.min(100, fill.percent)}%` }}
              />
            </div>
          </div>
        )}
        <Section>In this session</Section>
        {viewRows}
        <ChecklistRow sessionId={session.id} />
        <Section>Session</Section>
        {verbsShown ? <HoldVerbRows session={session} active={live} /> : null}
        <SessionEditControls key={`rename-${session.id}`} only="rename" {...editProps} />
        {session.replacedBySessionId === null ? (
          <HandOffControl
            session={session}
            agentName={agentName}
            contextText={fill === null ? null : contextLabel(fill)}
            agentsRunning={agentsRunning}
            request={handOff}
            chipText="Handing off · writing its note"
            row
          />
        ) : null}
        <HandoverControls
          session={session}
          handedToName={handedToName}
          onTakeBack={onTakeBack}
          takingBack={takingBack}
          held={handingOff}
          row
        />
        <SessionEditControls key={`retire-${session.id}`} only="retire" {...editProps} />
        {verbsShown ? <KillVerbRow session={session} active={live} /> : null}
      </div>
    </BottomSheet>
  );
};
