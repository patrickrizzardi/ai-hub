import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { PauseAllState } from '@shared/validation/PauseAll';

import { usePauseAll, usePauseAllNow, useResumeAllNow, useStillStopping } from '../api/pauseAll';
import { useAgents } from '../../library/api/queries';
import { barPhaseOf, stopProgressOf } from '../logic/barPhase';

/*
 * The status bar along the bottom of every page (Pause all, frame C of the approved mockup): the
 * hub's run state on the left and Pause all / Resume all on the right. One click each way, no
 * confirm. Four faces: running (rail colour, counts), pausing (pale amber, "N of M stopped"),
 * paused (solid amber, only once every run has really stopped) and resuming (rail colour, spinner).
 */

const PauseGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="flex-none">
    <rect x="2" y="1.5" width="2.8" height="9" rx=".6" fill="currentColor" />
    <rect x="7.2" y="1.5" width="2.8" height="9" rx=".6" fill="currentColor" />
  </svg>
);

const PlayGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="flex-none">
    <path d="M3 1.6v8.8L10.2 6z" fill="currentColor" />
  </svg>
);

const barShape =
  'flex min-h-8 items-center gap-3 pr-1.5 pl-3.5 max-sm:min-h-11 max-sm:gap-2 max-sm:pr-2 max-sm:pl-3';

const TIP_PAUSE =
  'Stops every agent’s current step now. No agent starts a new run; messages to and from agents wait in order until Resume all.';

const tipResume = (waiting: number): string =>
  `${waiting === 0 ? 'Lets agents start again' : `Delivers the ${waiting} waiting message${waiting === 1 ? '' : 's'}, in order; agents carry on`}. Agents you paused one by one stay paused.`;

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

const timeOfDay = (iso: string | null): string | null =>
  iso === null
    ? null
    : new Date(iso).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });

const Count = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <b className="font-medium text-fg">{children}</b>
);

/** The pale-amber and neutral bars' button: held at rest while the request is on its way. */
const BusyButton = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}): ReactElement => (
  <Button
    variant="ghost"
    size="sm"
    disabled
    aria-label={label}
    className="ring-1 ring-line-strong ring-inset disabled:cursor-default disabled:opacity-100 max-sm:h-8"
  >
    {children}
  </Button>
);

const RunningBar = ({
  state,
  onPause,
}: {
  readonly state: PauseAllState | undefined;
  readonly onPause: () => void;
}): ReactElement => (
  <footer
    aria-label="Hub run state"
    className={cx(barShape, 'border-t border-line-solid bg-rail text-meta text-dim')}
  >
    <StatusDot
      status={state !== undefined && state.running > 0 ? 'ok' : 'idle'}
      pulse={false}
      label="Agents"
    />
    {state === undefined ? null : (
      <span className="truncate font-mono">
        <Count>{state.running}</Count> running
        <span className="max-sm:hidden">
          {' · '}
          <Count>{state.pausedOwn}</Count> paused · <Count>{state.held}</Count> waiting
        </span>
      </span>
    )}
    <span className="ml-auto" />
    <Tooltip content={TIP_PAUSE} align="end">
      <Button variant="secondary" size="sm" onClick={onPause} className="max-sm:h-8">
        <PauseGlyph size={10} />
        Pause all
      </Button>
    </Tooltip>
  </footer>
);

const PausingBar = ({ state }: { readonly state: PauseAllState | undefined }): ReactElement => {
  const progress = stopProgressOf(state);
  const stoppingIds = useStillStopping(true, state?.running ?? 0).data ?? [];
  const agents = useAgents().data ?? [];
  const stillStopping = agents
    .filter((agent) => stoppingIds.includes(agent.id))
    .map((agent) => agent.name);
  return (
    <footer
      role="status"
      aria-live="polite"
      className={cx(
        barShape,
        'border-t border-warn-hair bg-[rgb(245_165_36/0.14)] text-label text-warn',
      )}
    >
      <Spinner size={12} tone="warn" label="Stopping" />
      <b className="font-semibold whitespace-nowrap">
        Pausing…
        {progress === null ? '' : ` ${progress.stopped} of ${progress.total} stopped`}
      </b>
      {stillStopping.length === 0 ? null : (
        <span className="min-w-0 truncate text-prose max-sm:hidden">
          Still stopping: {stillStopping.join(', ')}
        </span>
      )}
      <span className="ml-auto" />
      <BusyButton label="Pausing, no second click needed">
        <span className="contents max-sm:hidden">
          <PauseGlyph size={10} />
        </span>
        Pausing…
      </BusyButton>
    </footer>
  );
};

const PausedBar = ({
  state,
  onResume,
  failure,
}: {
  readonly state: PauseAllState;
  readonly onResume: () => void;
  readonly failure: string | null;
}): ReactElement => {
  const since = timeOfDay(state.pausedAt);
  return (
    <footer
      aria-label="All agents paused"
      className={cx(barShape, 'bg-warn text-label text-on-warn')}
    >
      <PauseGlyph size={12} />
      <b className="font-bold tracking-[0.02em] whitespace-nowrap">
        <span className="max-sm:hidden">ALL AGENTS </span>PAUSED
      </b>
      <span className="min-w-0 truncate max-sm:hidden">
        {failure ?? (
          <>
            {since === null ? '' : `since ${since} · `}
            {plural(state.held, 'message')} waiting
            {state.pausedOwn === 0 ? '' : ` · ${state.pausedOwn} paused on its own`}
          </>
        )}
      </span>
      <span className="hidden whitespace-nowrap max-sm:inline">{state.held} waiting</span>
      <span className="ml-auto" />
      <Tooltip content={tipResume(state.held)} align="end">
        <button
          type="button"
          onClick={onResume}
          className="inline-flex h-6 items-center gap-[7px] rounded-control bg-on-warn px-[11px] text-label font-semibold whitespace-nowrap text-warn max-sm:h-8"
        >
          <PlayGlyph size={10} />
          Resume all
        </button>
      </Tooltip>
    </footer>
  );
};

const ResumingBar = ({ held }: { readonly held: number }): ReactElement => (
  <footer
    role="status"
    aria-live="polite"
    className={cx(barShape, 'border-t border-line-solid bg-rail text-label text-fg')}
  >
    <Spinner size={12} label="Resuming" />
    <b className="font-semibold whitespace-nowrap">Resuming…</b>
    <span className="truncate font-mono text-meta text-dim max-sm:hidden">
      {held === 0 ? 'starting agents' : `delivering ${plural(held, 'waiting message')} in order`}
    </span>
    <span className="hidden font-mono text-meta whitespace-nowrap text-dim max-sm:inline">
      {plural(held, 'message')}
    </span>
    <span className="ml-auto" />
    <BusyButton label="Resuming, no second click needed">
      <span className="contents max-sm:hidden">
        <PlayGlyph size={10} />
      </span>
      Resuming…
    </BusyButton>
  </footer>
);

/** The bar of the hub's frame: one per page, under the work area. */
export const PauseAllBar = (): ReactElement => {
  const { data: state } = usePauseAll();
  const pause = usePauseAllNow();
  const resume = useResumeAllNow();
  const phase = barPhaseOf({
    state,
    pauseRequested: pause.isPending,
    resumeRequested: resume.isPending,
  });
  const failure = pause.error ?? resume.error;
  const failureText = failure === null ? null : `Failed: ${failure.message}`;
  const clickPause = (): void => pause.mutate(undefined);
  const clickResume = (): void => resume.mutate(undefined);

  if (phase === 'pausing') {
    return <PausingBar state={state} />;
  }
  if (phase === 'resuming') {
    return <ResumingBar held={state?.held ?? 0} />;
  }
  if (phase === 'paused' && state !== undefined) {
    return <PausedBar state={state} onResume={clickResume} failure={failureText} />;
  }
  return <RunningBar state={state} onPause={clickPause} />;
};
