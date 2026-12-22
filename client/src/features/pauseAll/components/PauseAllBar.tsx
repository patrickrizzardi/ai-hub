import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatElapsed } from '@/lib/duration';
import type { PauseAllState } from '@shared/validation/PauseAll';

import { useAllControl, useControlsWatch } from '../../agentControls/api/agentControls';
import { useControlNames } from '../../agentControls/api/useControlNames';
import { KillDialog } from '../../agentControls/components/KillDialog';
import { KillToast } from '../../agentControls/components/KillToast';
import { StopDialog } from '../../agentControls/components/StopDialog';
import { runningForMs } from '../../agentControls/logic/dialogModel';
import { useSessionsByIds } from '../../sessions/api/boundedReads';
import { useSettings } from '../../settings/api/queries';
import { usePauseAll } from '../api/pauseAll';
import { barCountsOf, agentHoldSetters, pauseCountsOf, timeOfDay } from '../logic/pauseView';
import { capacityOf } from '../logic/runningCopy';
import { RunningCounts } from './RunningCounts';
import { RunningSheet } from './RunningSheet';
import { KillGlyph, PauseGlyph, PlayGlyph, StopGlyph } from './glyphs';
import { barPhaseOf, stopProgressOf } from '../logic/barPhase';
import { useKeepBarFocus } from '../logic/useKeepBarFocus';

/*
 * The status bar along the bottom of every page (frames 1 and 5 of the approved mockup, extending
 * Pause all's frame C): the hub's run state on the left and the three "all" verbs on the right, in the
 * ladder of loss: Kill all (red), Stop all (amber), Pause all (neutral, in its approved corner).
 * Pause all and Resume all act at once; Stop all and Kill all open their live dialogs first.
 * Four faces: running (rail colour, counts), pausing or stopping (pale amber, "N of M"), held (solid
 * amber, only once every run has really stopped) and resuming (rail colour, spinner).
 */

const barShape =
  'flex min-h-8 items-center gap-3 pr-1.5 pl-3.5 max-sm:min-h-11 max-sm:gap-2 max-sm:pr-2 max-sm:pl-3';

const TIP_KILL =
  'Drops every running step and every unread message; no reports go up. Agents stay and can be messaged again. Asks you to confirm first.';
const TIP_STOP =
  'Interrupts every running agent now and holds it. The cut steps’ partial output is lost. Opens a live list first, so you can let a call finish.';
const TIP_PAUSE =
  'Each agent finishes the tool call it is running, then holds. Nothing is lost. Messages wait in order until you resume. No dialog.';
const TIP_NOTHING_TO_STOP = 'Nothing running to stop';
const TIP_NOTHING_TO_KILL = 'Nothing running to kill';

const tipResume = (waiting: number): string =>
  `${waiting === 0 ? 'Lets agents start again' : `Delivers the ${waiting} waiting message${waiting === 1 ? '' : 's'}, in order; agents carry on`}. Holds an agent set stay: you can resume those one by one.`;

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

const Hairline = (): ReactElement => (
  <span aria-hidden="true" className="mx-0.5 h-3.5 w-px flex-none self-center bg-line-strong" />
);

/** The bar's verb button: 24 px on a desktop, 32 px on a phone, inside the 44 px bar. */
const barButton = 'h-6 px-2.5 max-sm:h-8';

interface VerbButtonProps {
  readonly tip: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  /** Why a disabled verb is disabled; shown as its tip. */
  readonly disabledTip?: string;
  readonly children: ReactNode;
}

/** Kill all: red outline; on the amber bar a dark chip so red still reads. */
const KillAllButton = ({
  onClick,
  disabled = false,
  onAmber = false,
}: {
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly onAmber?: boolean;
}): ReactElement => (
  <Tooltip content={disabled ? TIP_NOTHING_TO_KILL : TIP_KILL} align="end">
    {onAmber ? (
      // A plain button, not the danger variant: the variant's transparent fill would fight the dark
      // chip, and crit text on amber is only 2.2:1 (on the chip it is 5.0:1).
      <button
        type="button"
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onClick}
        className="inline-flex h-6 items-center gap-1.5 rounded-control bg-on-warn px-2.5 text-label font-medium whitespace-nowrap text-crit hover:brightness-125 focus-visible:outline-on-warn max-sm:h-8"
      >
        <KillGlyph size={10} />
        Kill all
      </button>
    ) : (
      <Button
        variant="danger"
        size="sm"
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onClick}
        className={barButton}
      >
        <KillGlyph size={10} />
        Kill all
      </Button>
    )}
  </Tooltip>
);

const StopAllButton = ({
  onClick,
  disabled,
  label,
  tip,
}: Pick<VerbButtonProps, 'onClick' | 'disabled'> & {
  readonly label: string;
  readonly tip: string;
}): ReactElement => (
  <Tooltip content={disabled === true ? TIP_NOTHING_TO_STOP : tip} align="end">
    <Button
      variant="warn-outline"
      size="sm"
      aria-disabled={disabled === true ? true : undefined}
      onClick={disabled === true ? undefined : onClick}
      className={barButton}
    >
      <StopGlyph size={10} />
      {label}
    </Button>
  </Tooltip>
);

const BusyButton = ({
  children,
  label,
  glyph,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly glyph: ReactElement;
}): ReactElement => (
  <Button
    variant="ghost"
    size="sm"
    disabled
    aria-label={label}
    className={cx(
      barButton,
      'ring-1 ring-line-strong ring-inset disabled:cursor-default disabled:opacity-100',
    )}
  >
    <span className="contents max-sm:hidden">{glyph}</span>
    {children}
  </Button>
);

interface VerbHandlers {
  readonly openKill: () => void;
  readonly openStop: () => void;
  readonly stopNow: () => void;
  readonly pauseNow: () => void;
  readonly resumeNow: () => void;
}

const RunningBar = ({
  state,
  verbs,
}: {
  readonly state: PauseAllState | undefined;
  readonly verbs: VerbHandlers;
}): ReactElement => {
  const counts = barCountsOf(state);
  const limit = useSettings().data?.maxRunningSessions.value;
  const [sheetOpen, setSheetOpen] = useState(false);
  const anyHeld = counts.paused + counts.stopped + counts.waiting > 0;
  const capacity = limit === undefined ? undefined : capacityOf(counts.running, limit);
  return (
    <footer
      data-pause-bar
      aria-label="Hub run state"
      className={cx(
        barShape,
        '@container border-t border-line-solid bg-rail text-meta text-dim max-sm:flex-wrap max-sm:gap-y-0',
      )}
    >
      <StatusDot status={counts.running > 0 ? 'ok' : 'idle'} pulse={false} label="Agents" />
      {state === undefined || capacity === undefined ? (
        <span className="ml-auto" />
      ) : (
        <>
          <RunningCounts
            counts={counts}
            capacity={capacity}
            sheetOpen={sheetOpen}
            onOpenSheet={() => setSheetOpen(true)}
          />
          <RunningSheet
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            counts={counts}
            capacity={capacity}
          />
        </>
      )}
      <span className="ml-auto flex items-center gap-1.5 max-sm:gap-1">
        <KillAllButton onClick={verbs.openKill} disabled={counts.running === 0 && !anyHeld} />
        <Hairline />
        <StopAllButton
          onClick={verbs.openStop}
          disabled={counts.running === 0}
          label="Stop all"
          tip={TIP_STOP}
        />
        <Tooltip content={TIP_PAUSE} align="end">
          <Button variant="secondary" size="sm" onClick={verbs.pauseNow} className={barButton}>
            <PauseGlyph size={10} />
            Pause all
          </Button>
        </Tooltip>
      </span>
    </footer>
  );
};

/** What is still running while the bar is pausing or stopping: each agent, its tool call and its clock. */
const useStillRunning = (): ReadonlyArray<string> => {
  const names = useControlNames();
  const { watched } = useControlsWatch({ kind: 'all' });
  const now = useNow();
  if (watched === undefined) return [];
  const skew = watched.receivedAt - Date.parse(watched.preview.at);
  return watched.preview.sessions
    .filter((session) => session.state !== 'idle')
    .map((session) => {
      const call = session.toolCall;
      const startedAt = call?.startedAt ?? session.runStartedAt;
      const clock =
        startedAt === null ? '' : ` · ${formatElapsed(runningForMs(startedAt, now, skew))}`;
      return `${names.agentLabel(session.agentId)} (${call === null ? 'its reply' : call.name}${clock})`;
    });
};

const PausingBar = ({
  state,
  verbs,
}: {
  readonly state: PauseAllState | undefined;
  readonly verbs: VerbHandlers;
}): ReactElement => {
  const progress = stopProgressOf(state);
  const stopping = state?.kind === 'stop';
  const stillRunning = useStillRunning();
  return (
    <footer
      data-pause-bar
      role="status"
      aria-live="polite"
      className={cx(
        barShape,
        'border-t border-warn-hair bg-[rgb(245_165_36/0.14)] text-label text-warn',
      )}
    >
      <Spinner size={12} tone="warn" label={stopping ? 'Stopping' : 'Pausing'} />
      <b className="min-w-0 truncate font-semibold">
        {stopping ? 'Stopping…' : 'Pausing…'}
        {progress === null
          ? ''
          : ` ${progress.stopped} of ${progress.total} ${stopping ? 'stopped' : 'paused'}`}
      </b>
      {stillRunning.length === 0 ? null : (
        <span className="min-w-0 truncate text-prose max-sm:hidden">
          {stopping ? 'Waiting for ' : 'Still finishing: '}
          {stillRunning.join(', ')}
        </span>
      )}
      <span className="ml-auto" />
      <span className="flex items-center gap-1.5 max-sm:gap-1">
        <KillAllButton onClick={verbs.openKill} />
        <Hairline />
        <StopAllButton
          onClick={stopping ? verbs.stopNow : verbs.openStop}
          label={stopping ? 'Stop it now' : 'Stop all now'}
          tip={
            stopping
              ? 'Cuts the call you let through at once. No second dialog: you already confirmed Stop.'
              : 'Opens the Stop list with only the agents still running, so a long call can be cut short.'
          }
        />
        <span className="max-sm:hidden">
          {stopping ? (
            <BusyButton label="Stopping, no second click needed" glyph={<StopGlyph size={10} />}>
              Stopping…
            </BusyButton>
          ) : (
            <BusyButton label="Pausing, no second click needed" glyph={<PauseGlyph size={10} />}>
              Pausing…
            </BusyButton>
          )}
        </span>
      </span>
    </footer>
  );
};

const HeldBar = ({
  state,
  verbs,
  failure,
}: {
  readonly state: PauseAllState;
  readonly verbs: VerbHandlers;
  readonly failure: string | null;
}): ReactElement => {
  const sessions = useSessionsByIds(state.ownPaused.map((entry) => entry.sessionId)).data ?? [];
  const names = useControlNames();
  const since = state.pausedAt === null ? null : timeOfDay(state.pausedAt);
  const { held } = pauseCountsOf(state);
  const stopped = state.kind === 'stop';
  const setters = agentHoldSetters(
    state,
    (sessionId) => sessions.find((session) => session.id === sessionId)?.hold ?? null,
    names.agentLabel,
  );
  const byAgent = state.ownPaused.filter((entry) => !entry.owner).length;
  return (
    <footer
      data-pause-bar
      aria-label={stopped ? 'All agents stopped' : 'All agents paused'}
      className={cx(barShape, 'bg-warn text-label text-on-warn')}
    >
      {stopped ? <StopGlyph size={12} /> : <PauseGlyph size={12} />}
      <b className="font-bold tracking-[0.02em] whitespace-nowrap">
        <span className="max-sm:hidden">ALL AGENTS </span>
        {stopped ? 'STOPPED' : 'PAUSED'}
      </b>
      <span className="min-w-0 truncate max-sm:hidden">
        {failure ?? (
          <>
            {since === null ? 'by you' : `by you at ${since}`} · {held} held
            {stopped ? ' mid-step' : ''} · {plural(state.held, 'message')} waiting
            {byAgent === 0 ? '' : ` · ${byAgent} paused by ${setters.join(', ')}`}
          </>
        )}
      </span>
      <span className="hidden min-w-0 truncate max-sm:inline">{state.held} waiting</span>
      <span className="ml-auto" />
      <span className="flex items-center gap-1.5 max-sm:gap-1">
        <KillAllButton onClick={verbs.openKill} onAmber />
        <Hairline />
        <Tooltip content={tipResume(state.held)} align="end">
          <button
            type="button"
            onClick={verbs.resumeNow}
            className="inline-flex h-6 items-center gap-[7px] rounded-control bg-on-warn px-[11px] text-label font-semibold whitespace-nowrap text-warn focus-visible:outline-on-warn max-sm:h-8"
          >
            <PlayGlyph size={10} />
            Resume all
          </button>
        </Tooltip>
      </span>
    </footer>
  );
};

const ResumingBar = ({
  state,
  verbs,
}: {
  readonly state: PauseAllState | undefined;
  readonly verbs: VerbHandlers;
}): ReactElement => {
  const held = state?.held ?? 0;
  const { starting } = pauseCountsOf(state);
  return (
    <footer
      data-pause-bar
      role="status"
      aria-live="polite"
      className={cx(barShape, 'border-t border-line-solid bg-rail text-label text-fg')}
    >
      <Spinner size={12} label="Resuming" />
      <b className="font-semibold whitespace-nowrap">Resuming…</b>
      <span className="truncate font-mono text-meta text-dim max-sm:hidden">
        {held === 0 ? '' : `delivering ${plural(held, 'waiting message')} in order · `}
        {plural(starting, 'agent')} starting
      </span>
      <span className="hidden min-w-0 truncate font-mono text-meta text-dim max-sm:inline">
        {plural(held, 'message')}
      </span>
      <span className="ml-auto" />
      <span className="flex items-center gap-1.5 max-sm:gap-1">
        <KillAllButton onClick={verbs.openKill} />
        <Hairline />
        <StopAllButton onClick={verbs.openStop} disabled label="Stop all" tip={TIP_STOP} />
        <span className="max-sm:hidden">
          <BusyButton label="Resuming, no second click needed" glyph={<PlayGlyph size={10} />}>
            Resuming…
          </BusyButton>
        </span>
      </span>
    </footer>
  );
};

/** The bar of the hub's frame: one per page, under the work area. */
export const PauseAllBar = (): ReactElement => {
  const { data: state } = usePauseAll();
  const pause = useAllControl('pause');
  const stop = useAllControl('stop');
  const resume = useAllControl('resume');
  const [dialog, setDialog] = useState<'stop' | 'kill' | null>(null);
  const phase = barPhaseOf({
    state,
    pauseRequested: pause.isPending,
    resumeRequested: resume.isPending,
  });
  useKeepBarFocus(phase);
  const failure = pause.error ?? stop.error ?? resume.error;
  const failureText = failure === null ? null : `Failed: ${failure.message}`;
  const verbs: VerbHandlers = {
    openKill: () => setDialog('kill'),
    openStop: () => setDialog('stop'),
    stopNow: () => stop.mutate({}),
    pauseNow: () => pause.mutate(undefined),
    resumeNow: () => resume.mutate(undefined),
  };

  const barOf = (): ReactElement => {
    if (phase === 'pausing') return <PausingBar state={state} verbs={verbs} />;
    if (phase === 'resuming') return <ResumingBar state={state} verbs={verbs} />;
    if (phase === 'paused' && state !== undefined) {
      return <HeldBar state={state} verbs={verbs} failure={failureText} />;
    }
    return <RunningBar state={state} verbs={verbs} />;
  };
  return (
    <>
      {barOf()}
      <KillToast />
      {dialog === 'stop' ? (
        <StopDialog
          scope={{ kind: 'all' }}
          open
          onOpenChange={(open) => setDialog(open ? 'stop' : null)}
        />
      ) : null}
      {dialog === 'kill' ? (
        <KillDialog
          scope={{ kind: 'all' }}
          open
          onOpenChange={(open) => setDialog(open ? 'kill' : null)}
        />
      ) : null}
    </>
  );
};
