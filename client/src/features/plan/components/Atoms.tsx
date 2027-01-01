import type { TaskStatus } from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { statusStyle } from '../../board/components/Atoms';
import type { RollupState } from '../logic/filter';
import { rollupWords } from '../logic/filter';
import type { Progress, StepState } from '../logic/tree';

/* The small pieces the Plan tab's tree and pane share, ported from docs/mockups/plan-page-focus.html. */

const glyphs = {
  chevron: <path d="M6 3.5 10.5 8 6 12.5" />,
  check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
  me: (
    <>
      <circle cx="8" cy="5.5" r="2.6" />
      <path d="M3 14c.8-2.7 2.7-4.1 5-4.1s4.2 1.4 5 4.1" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8V8l2.2 1.5" />
    </>
  ),
  link: (
    <>
      <path d="M6.5 9.5l3-3" />
      <path d="M5.2 7.8 3.8 9.2a2.3 2.3 0 0 0 3.2 3.2l1.4-1.4" />
      <path d="M10.8 8.2l1.4-1.4A2.3 2.3 0 0 0 9 3.6L7.6 5" />
    </>
  ),
  plan: (
    <>
      <circle cx="8" cy="8" r="6" />
      <circle cx="8" cy="8" r="2.4" />
    </>
  ),
  x: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M6 6l4 4M10 6l-4 4" />
    </>
  ),
  stop: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M4 12 12 4" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  open: (
    <>
      <path d="M4 2.5 8 6.5 12 2.5" />
      <path d="M4 13.5 8 9.5 12 13.5" />
    </>
  ),
  shut: (
    <>
      <path d="M4 6.5 8 2.5 12 6.5" />
      <path d="M4 9.5 8 13.5 12 9.5" />
    </>
  ),
  back: <path d="M10 3.5 5.5 8 10 12.5" />,
  sep: <path d="M6 4l4 4-4 4" />,
} as const;

export type GlyphName = keyof typeof glyphs;

/** One of the mockup's 16px line glyphs. Decorative: the control that holds it carries the name. */
export const Glyph = ({
  name,
  size = 13,
  strokeWidth = 1.8,
  className,
}: {
  readonly name: GlyphName;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly className?: string | undefined;
}): ReactElement => (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={cx('flex-none', className)}
  >
    {glyphs[name]}
  </svg>
);

/** The small spinning ring of a card whose verifiers are still out. */
export const Spin = ({ className }: { readonly className?: string }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'inline-block size-[9px] flex-none animate-spinner rounded-round border-[1.5px] border-current border-r-transparent',
      className,
    )}
  />
);

const percent = (part: number, total: number): string =>
  total === 0 ? '0%' : `${((part / total) * 100).toFixed(1)}%`;

/** Done, live and blocked as three runs along a thin track. */
export const ProgressBar = ({
  progress,
  className,
}: {
  readonly progress: Progress;
  readonly className?: string;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'inline-flex h-1 w-14 flex-none overflow-hidden rounded-round bg-surface-3',
      className,
    )}
  >
    <i className="block h-full bg-ok" style={{ width: percent(progress.done, progress.total) }} />
    <i
      className="block h-full bg-acc opacity-75"
      style={{ width: percent(progress.live, progress.total) }}
    />
    <i
      className="block h-full bg-crit"
      style={{ width: percent(progress.blocked, progress.total) }}
    />
  </span>
);

/** The bar with its count beside it, such as "16/24". */
export const Prog = ({
  progress,
  children,
  className,
}: {
  readonly progress: Progress;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex flex-none items-center gap-2 font-mono text-meta leading-none font-medium whitespace-nowrap text-dim',
      className,
    )}
  >
    <ProgressBar progress={progress} />
    {children}
  </span>
);

const markTones = {
  plain: 'bg-surface-2 text-dim',
  ver: 'bg-[color-mix(in_srgb,var(--color-st-needs-review)_13%,transparent)] text-st-needs-review',
  fail: 'bg-crit-soft text-crit',
  needs: 'bg-warn-soft font-semibold text-warn ring-1 ring-warn-hair ring-inset',
  blk: 'bg-crit-soft text-crit',
  spike: 'bg-[color-mix(in_srgb,var(--color-acc-2)_10%,transparent)] text-acc-2',
  live: 'bg-acc-soft text-acc',
} as const;

/** A small marker chip: what a card waits on, a failed verification, a live count. */
export const Mark = ({
  tone = 'plain',
  children,
}: {
  readonly tone?: keyof typeof markTones;
  readonly children: ReactNode;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex flex-none items-center gap-[5px] rounded-chip px-1.5 py-1 text-micro leading-none font-medium whitespace-nowrap',
      markTones[tone],
    )}
  >
    {children}
  </span>
);

const tagTones = {
  dim: 'bg-surface-2 text-dim',
  // a verifier lens, and an agent checking a card through one
  lens: 'bg-surface-2 text-acc-2',
  // an agent with no lens: words, not a value
  none: 'bg-surface-2 font-sans text-faint',
  // a lens no allowed agent carries
  warn: 'bg-warn-soft text-warn',
} as const;

/** A mono tag: a measure's kind, a tool, a verifier lens. */
export const Tag = ({
  children,
  tone = 'dim',
  className,
}: {
  readonly children: ReactNode;
  readonly tone?: keyof typeof tagTones;
  readonly className?: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex flex-none items-center gap-1 rounded-chip px-[5px] py-[3px] font-mono text-[10.5px] leading-none font-medium whitespace-nowrap',
      tagTones[tone],
      className,
    )}
  >
    {children}
  </span>
);

/** A step's box: ticked, the one being worked (a ring breathes round it), or still to do. */
export const StepCheck = ({ state }: { readonly state: StepState }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'inline-grid size-3.5 flex-none place-items-center rounded-[3px] text-on-acc',
      state === 'done' ? 'bg-ok' : 'shadow-[inset_0_0_0_1.5px_var(--color-faint)]',
      state === 'now' && 'animate-plan-ring',
    )}
  >
    <Glyph
      name="check"
      size={10}
      strokeWidth={2.6}
      className={state === 'done' ? undefined : 'invisible'}
    />
  </span>
);

/** "now": the step a worker is on. */
export const NowTag = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="flex-none animate-pulse-dot rounded-chip bg-acc-soft px-[5px] py-[3px] font-mono text-[10.5px] leading-none font-medium whitespace-nowrap text-acc">
    {children}
  </span>
);

/** A section of the pane, with its small caps heading. */
export const Section = ({
  title,
  children,
  className,
  ...rest
}: {
  readonly title?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly 'data-section'?: string;
}): ReactElement => (
  <section
    className={cx(
      'grid gap-2.5 border-b border-line px-[18px] py-3.5 last:border-b-0 max-[720px]:px-4',
      className,
    )}
    {...rest}
  >
    {title === undefined ? null : (
      <h3 className="m-0 flex items-center gap-2 font-mono text-[10.5px] leading-none font-medium tracking-[0.12em] text-dim uppercase">
        {title}
      </h3>
    )}
    {children}
  </section>
);

/** Body text in a section, at reading width. */
export const Txt = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 max-w-[75ch] text-row leading-[1.55] text-fg">{children}</p>
);

/** A quieter line: what a section holds when it has nothing yet. */
export const Muted = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-ui leading-[1.5] text-dim">{children}</p>
);

/** The grid of small labelled facts. */
export const Facts = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-3 max-[720px]:grid-cols-2">
    {children}
  </div>
);

export const Fact = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid min-w-0 gap-1">
    <small className="text-meta leading-none text-faint">{label}</small>
    <b className="flex flex-wrap items-center gap-1.5 text-ui leading-[1.3] font-medium">
      {children}
    </b>
  </div>
);

/** A link-styled button that picks an item in the tree. */
export const Go = ({
  onGo,
  children,
  className,
}: {
  readonly onGo: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <button
    type="button"
    onClick={onGo}
    className={cx(
      'cursor-pointer border-0 bg-transparent p-0 text-left text-acc hover:underline',
      className,
    )}
  >
    {children}
  </button>
);

export interface LadderRung {
  readonly key: string;
  readonly status: TaskStatus;
  readonly kind: string;
  readonly name: string;
  readonly aside: ReactNode;
  readonly me: boolean;
  readonly onGo: () => void;
}

/** "Where it sits": the chain from the top plan down to the item, the item last and marked. */
export const Ladder = ({ rungs }: { readonly rungs: ReadonlyArray<LadderRung> }): ReactElement => (
  <ol className="m-0 grid list-none p-0">
    {rungs.map((rung) => (
      <li
        key={rung.key}
        className="relative before:absolute before:top-0 before:bottom-0 before:left-[9px] before:w-px before:bg-acc-dash first:before:top-1/2 last:before:bottom-1/2"
      >
        <button
          type="button"
          onClick={rung.onGo}
          aria-current={rung.me ? 'true' : undefined}
          className={cx(
            'grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-control border-0 py-[7px] pr-2 pl-0.5 text-left text-fg max-[720px]:py-2.5',
            rung.me ? 'bg-acc-soft' : 'bg-transparent hover:bg-surface-2',
          )}
        >
          <span
            aria-hidden="true"
            style={statusStyle(rung.status)}
            className="relative z-[1] size-[7px] justify-self-center rounded-round bg-(--c) shadow-[0_0_0_3px_var(--color-surface)]"
          />
          <span className="grid min-w-0 gap-0.5">
            <span
              className={cx(
                'font-mono text-[10.5px] leading-[1.2] font-medium',
                rung.me ? 'text-acc' : 'text-faint',
              )}
            >
              {rung.kind}
            </span>
            <span className={cx('text-ui leading-[1.35]', rung.me && 'font-semibold')}>
              {rung.name}
            </span>
          </span>
          {rung.aside}
        </button>
      </li>
    ))}
  </ol>
);

type MarkState = RollupState | 'cancelled';

const stateStyles: Readonly<Record<MarkState, { glyph: string; word: string }>> = {
  done: { glyph: 'bg-st-done', word: 'text-st-done' },
  doing: {
    glyph:
      'border-[1.5px] border-st-in-progress bg-[linear-gradient(90deg,transparent_50%,var(--color-st-in-progress)_50%)]',
    word: 'text-st-in-progress',
  },
  notStarted: { glyph: 'border-[1.5px] border-dashed border-idle', word: 'text-dim' },
  cancelled: { glyph: 'border-[1.5px] border-dashed border-idle', word: 'text-dim' },
};

export const StateGlyph = ({ state }: { readonly state: MarkState }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'inline-grid size-[13px] flex-none place-items-center rounded-round',
      stateStyles[state].glyph,
    )}
  >
    {state === 'done' ? (
      <svg viewBox="0 0 13 13" width="13" height="13" fill="none">
        <path
          d="M3.8 6.7l1.8 1.8 3.6-3.8"
          stroke="var(--color-surface)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ) : null}
  </span>
);

export const StateMark = ({ state }: { readonly state: MarkState }): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 text-small leading-none font-medium whitespace-nowrap',
      stateStyles[state].word,
    )}
  >
    <StateGlyph state={state} />
    {state === 'cancelled' ? 'Cancelled' : rollupWords[state]}
  </span>
);

export const NoIntentTag = (): ReactElement => (
  <span className="inline-flex items-center rounded-chip bg-surface-3 px-1.5 py-[3px] align-middle text-micro leading-none font-normal text-dim">
    no intent written
  </span>
);
