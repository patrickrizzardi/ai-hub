import type { ReactElement } from 'react';

import type { Step, WalkthroughView } from '@shared/validation/Walkthrough';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { clockOf, finishedStepWords } from '../logic/walkthroughModel';

export type StationKind =
  'done' | 'skipped' | 'current' | 'stuck' | 'ahead' | 'removed' | 'waiting';

export const stationKindOf = (
  step: Step,
  stuckKey: string | null,
  waitingKey: string | null,
): StationKind => {
  if (step.state === 'ahead') {
    return step.key === waitingKey ? 'waiting' : 'ahead';
  }
  if (step.key === stuckKey && step.state === 'current') {
    return 'stuck';
  }
  return step.state === 'current' ? 'current' : step.state;
};

const stateWords: Record<StationKind, string> = {
  done: 'done',
  skipped: 'skipped',
  current: 'current',
  stuck: 'stuck',
  ahead: 'ahead',
  removed: 'removed',
  waiting: 'waiting for the agent',
};

const ringBase = 'block rounded-round';

const sizeClassOf = (kind: StationKind, added: boolean): string => {
  if (kind === 'current' || kind === 'stuck') {
    return 'size-3.5';
  }
  return added ? 'size-2' : 'size-2.5';
};

const markClass = (kind: StationKind, added: boolean): string => {
  if (kind === 'removed') {
    return 'text-dim';
  }
  const shape = added ? 'rotate-45 rounded-[1px]' : ringBase;
  const size = sizeClassOf(kind, added);
  const look = {
    done: 'border-[1.5px] border-dim bg-dim',
    skipped: cx(
      'border-[1.5px] border-dim',
      added
        ? 'bg-surface'
        : 'bg-[linear-gradient(135deg,transparent_42%,var(--color-dim)_42%,var(--color-dim)_58%,transparent_58%)]',
    ),
    current: added
      ? 'border-2 border-acc bg-acc'
      : 'border-2 border-acc bg-[radial-gradient(circle,var(--color-acc)_0_2.5px,var(--color-surface)_3px)]',
    stuck: added
      ? 'border-2 border-warn bg-warn'
      : 'border-2 border-warn bg-[radial-gradient(circle,var(--color-warn)_0_2.5px,var(--color-surface)_3px)]',
    ahead: 'border-[1.5px] border-control-edge bg-surface',
    waiting: 'border-2 border-line-strong border-t-acc bg-surface motion-safe:animate-spin',
  } as const;
  return cx(shape, size, look[kind]);
};

const tickClass = (kind: StationKind): string =>
  cx(
    '@max-[723px]/wt:h-1.5 @max-[723px]/wt:w-full @max-[723px]/wt:max-w-2.5 @max-[723px]/wt:rounded-[1px] @max-[723px]/wt:border-0',
    kind === 'current' || kind === 'stuck' ? '@max-[723px]/wt:h-2.5 @max-[723px]/wt:max-w-3.5' : '',
  );

const Mark = ({
  kind,
  added,
  many,
}: {
  readonly kind: StationKind;
  readonly added: boolean;
  readonly many: boolean;
}): ReactElement =>
  kind === 'removed' ? (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className="size-3 text-dim"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <path d="M2 2l8 8M10 2l-8 8" />
    </svg>
  ) : (
    <i aria-hidden="true" className={cx(markClass(kind, added), many && tickClass(kind))} />
  );

const tipOf = (step: Step, kind: StationKind): string => {
  const at = clockOf(step.resolvedAt);
  const title = `${step.key.toUpperCase()} · ${step.title}`;
  if (kind === 'done' || kind === 'skipped' || kind === 'removed') {
    return `${title} · ${finishedStepWords(step).toLowerCase()}`;
  }
  return at === '' ? `${title} · ${stateWords[kind]}` : title;
};

const ariaOf = (step: Step, kind: StationKind): string => {
  if (kind === 'current' || kind === 'stuck') {
    return `Step ${step.key.toUpperCase()}: ${step.title}, ${stateWords[kind]}`;
  }
  return `Step ${step.key.toUpperCase()}, ${stateWords[kind]}`;
};

export const StepStations = ({
  view,
  stuckKey,
  waitingKey,
  onOpenStep,
}: {
  readonly view: WalkthroughView;
  readonly stuckKey: string | null;
  readonly waitingKey: string | null;
  readonly onOpenStep: (key: string) => void;
}): ReactElement => {
  const many = view.steps.length > 12;
  return (
    <ol aria-label="Steps" className="m-0 flex list-none items-center p-1.5 pl-1.5">
      {view.steps.map((step, position): ReactElement => {
        const kind = stationKindOf(step, stuckKey, waitingKey);
        const last = position === view.steps.length - 1;
        const opens = kind === 'done' || kind === 'skipped' || kind === 'removed';
        const added = step.added !== null;
        const mark = <Mark kind={kind} added={added} many={many} />;
        const button = (
          <button
            type="button"
            aria-label={ariaOf(step, kind)}
            {...(kind === 'current' || kind === 'stuck' ? { 'aria-current': 'step' as const } : {})}
            onClick={opens ? (): void => onOpenStep(step.key) : undefined}
            className={cx(
              'relative grid size-6 flex-none place-items-center rounded-control border-0 bg-transparent p-0',
              opens ? 'cursor-pointer hover:bg-hover' : 'cursor-default',
              many &&
                '@max-[723px]/wt:h-6 @max-[723px]/wt:w-auto @max-[723px]/wt:min-w-0 @max-[723px]/wt:flex-1',
            )}
          >
            {mark}
          </button>
        );
        return (
          <li
            key={step.key}
            className={cx(
              'flex min-w-0 items-center',
              last ? 'flex-none' : 'flex-1',
              many && '@max-[723px]/wt:gap-0.5',
              many && last && '@max-[723px]/wt:flex-1',
            )}
          >
            <Tooltip content={tipOf(step, kind)}>{button}</Tooltip>
            {last ? null : (
              <span
                aria-hidden="true"
                className={cx(
                  'h-0.5 min-w-1 flex-1',
                  step.state === 'done' || step.state === 'skipped' ? 'bg-dim' : 'bg-line-strong',
                  many && '@max-[723px]/wt:hidden',
                )}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
};
