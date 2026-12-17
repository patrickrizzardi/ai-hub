import type { ReactElement } from 'react';
import { useRef } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { useMediaQuery } from '@/lib/useMediaQuery';
import type { ControlsScope } from '@shared/validation/AgentControls';

import { useAgentControl, useAllControl } from '../api/agentControls';
import { useControlNames } from '../api/useControlNames';
import { killDropsText, killTotals, letFinishIds } from '../logic/dialogModel';
import type { KillTotals } from '../logic/dialogModel';
import {
  killDescription,
  killSummary,
  killTitle,
  plural,
  targetLabelOf,
} from '../logic/dialogText';
import { killedText, showKillNotice } from '../logic/killNotice';
import { useControlsDialog } from '../logic/useControlsDialog';
import { KillGlyph, WarnGlyph } from '../../pauseAll/components/glyphs';
import { ControlsRows } from './ControlsRows';
import { ControlsSheet } from './ControlsSheet';
import { ListStatus } from './ListStatus';

interface KillDialogProps {
  readonly scope: ControlsScope;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** The red box under the list: what is dropped for good, and the way out that loses nothing. */
const DropsNotice = ({
  totals,
  noLoss,
}: {
  readonly totals: KillTotals;
  readonly noLoss: string;
}): ReactElement => {
  const dropsNow = killDropsText(totals);
  const leadsTold = totals.reports === 1 ? 'Its lead is' : 'Their leads are';
  return (
    <div className="m-[18px] grid gap-1 rounded-control border border-crit-edge bg-crit-wash px-3 py-2.5 text-label text-prose max-sm:m-4">
      <p className="m-0 flex gap-2 text-fg">
        <span className="mt-px text-crit">
          <WarnGlyph size={14} />
        </span>
        <span>
          <b className="font-semibold">Drops{totals.after > 0 ? '' : ' now'}, for good: </b>
          {dropsNow === '' ? 'nothing is running, and nothing is waiting' : dropsNow}
        </span>
      </p>
      <p className="m-0 pl-[22px] text-prose">
        {totals.reports > 0 ? `${leadsTold} not told and won’t get a report. ` : ''}
        To lose nothing, {noLoss} instead.
      </p>
    </div>
  );
};

/**
 * Kill all, or Kill on one agent and those below it (frame 4 of the approved mockup): the live list of
 * what would be dropped, a red total, and one click to confirm: no typing, since Kill is for "I need
 * this now". Focus opens on Cancel, so a stray Enter does nothing. "Let this finish" lets a call end
 * and keeps its output before the step and unread messages are dropped.
 */
export const KillDialog = ({ scope, open, onOpenChange }: KillDialogProps): ReactElement => {
  const data = useControlsDialog(scope, 'kill');
  const phone = useMediaQuery('(max-width: 639px)');
  const cancel = useRef<HTMLButtonElement>(null);
  const killAll = useAllControl('kill');
  const killOne = useAgentControl('kill');
  const { rows, ticked, preview } = data;
  const names = useControlNames([
    ...rows.map((row) => row.session.sessionId),
    ...(preview?.sessions.map((session) => session.sessionId) ?? []),
  ]);
  const sessions = rows.map((row) => row.session);
  const totals = killTotals(sessions, ticked);
  const pending = killAll.isPending || killOne.isPending;
  const failure = killAll.error ?? killOne.error;
  // what the notice says is what the dialog listed at the click, not what the server found since
  const onDone = {
    onSuccess: (): void => {
      showKillNotice(killedText(totals.agents, totals.unreadMessages));
      onOpenChange(false);
    },
  };

  const killNow = (): void => {
    const letFinish = letFinishIds(rows, ticked);
    const request = letFinish.length === 0 ? {} : { letFinish };
    if (scope.kind === 'all') killAll.mutate(request, onDone);
    else killOne.mutate({ sessionId: scope.sessionId, request }, onDone);
  };

  const target =
    scope.kind === 'agent'
      ? (sessions.find((session) => session.sessionId === scope.sessionId) ?? preview?.sessions[0])
      : undefined;
  const lead = target === undefined ? null : names.leadLabelOf(target);
  const primaryLabel = phone ? `Kill ${totals.agents}` : `Kill ${plural(totals.agents, 'agent')}`;

  return (
    <ControlsSheet
      open={open}
      onOpenChange={onOpenChange}
      tone="crit"
      icon={<WarnGlyph size={16} />}
      title={killTitle(scope, totals.agents, targetLabelOf(target, names.agentName))}
      description={killDescription(scope, lead)}
      live={data.status === 'ready'}
      focusRef={cancel}
      footer={
        <>
          {failure === null ? null : (
            <p role="alert" className="m-0 text-ui text-crit">
              Couldn’t kill: {failure.message}. Nothing was dropped.
            </p>
          )}
          <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
            <p className="m-0 mr-auto text-label text-prose">
              {killSummary(totals.agents, totals.after, totals.unreadMessages)}
            </p>
            <div className="flex items-center gap-2 max-sm:grid max-sm:grid-cols-2">
              <Button
                ref={cancel}
                variant="secondary"
                size="md"
                disabled={pending}
                onClick={() => onOpenChange(false)}
                className="focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:min-h-11"
              >
                Cancel
              </Button>
              <button
                type="button"
                disabled={data.status !== 'ready' || rows.length === 0 || pending}
                onClick={killNow}
                className={cx(
                  'inline-flex items-center justify-center gap-2 rounded-control bg-crit px-3.5 py-[9px] text-ui font-semibold whitespace-nowrap text-on-crit-dark transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:brightness-100 max-sm:min-h-11',
                )}
              >
                {pending ? <Spinner size={12} label="Killing" /> : <KillGlyph size={10} />}
                {primaryLabel}
              </button>
            </div>
          </div>
        </>
      }
    >
      <ListStatus
        data={data}
        reading="Reading what would be dropped…"
        failed="Couldn’t read what would be dropped"
        empty="Nothing running, and nothing unread to drop."
      />
      {rows.length === 0 ? null : (
        <>
          <ControlsRows
            verb="kill"
            rows={rows}
            ticked={ticked}
            onTick={data.onTick}
            onTickAll={data.onTickAll}
            now={data.now}
            skew={data.skew}
            names={names}
          />
          <DropsNotice totals={totals} noLoss={scope.kind === 'all' ? 'Pause all' : 'Pause it'} />
        </>
      )}
    </ControlsSheet>
  );
};
