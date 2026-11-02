import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { useNow } from '@/lib/clock';

import { formatAge, LEAD_TIP, stateInfo } from './runStates';
import { SessionGlyph } from './SessionGlyph';
import type { RunState } from './sessionTrees';
import { isFinished } from './sessionTrees';

const STALE_TIP =
  'Prompt outdated: the chart or its rules changed after this session started. It keeps the text it started with; new sessions get the new text.';

/** The refresh mark of a session whose rules changed after it started. */
export const StaleMark = ({ size = 11 }: { readonly size?: number }): ReactElement => (
  <svg
    viewBox="0 0 12 12"
    width={size}
    height={size}
    aria-hidden="true"
    className="fill-none stroke-current [stroke-width:1.6] [stroke-linecap:round] [stroke-linejoin:round]"
  >
    <path d="M10 6a4 4 0 1 1-1.2-2.8" />
    <path d="M10 1.8v2.4H7.6" />
  </svg>
);

/** How long a session has been going, re-read each second; "now" under a minute. */
export const Age = ({ since }: { readonly since: string }): ReactElement => {
  const now = useNow();
  return <time dateTime={since}>{formatAge(now - Date.parse(since))}</time>;
};

const restSurfaces: Partial<Record<RunState, string>> = {
  need: 'bg-warn/10 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)] hover:bg-warn/16',
  fail: 'bg-crit/8 shadow-[inset_0_0_0_1px_rgb(242_85_90/0.7)] hover:bg-crit/12',
  stall:
    "bg-surface after:pointer-events-none after:absolute after:inset-0 after:rounded-control after:border after:border-dashed after:border-warn after:content-[''] hover:bg-surface-2",
};

/** The node's fill and edge for its state: tint for needs-you, red ring for failed, dashed for stalled. */
const surface = (state: RunState, selected: boolean): string => {
  if (selected) {
    return cx(
      state === 'need' ? 'bg-warn/16' : 'bg-hover',
      'shadow-[inset_2px_0_0_var(--color-acc),inset_0_0_0_1px_rgb(255_255_255/0.16)]',
    );
  }
  return (
    restSurfaces[state] ??
    'bg-surface shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)] hover:bg-surface-2'
  );
};

/*
 * The motion round a node's edge (docs/mockups/running-alive.html): a light circles a working
 * session, a ring breathes round one that wants you. The orbit is a rotating cone of colour seen
 * through a 1.5px ring mask, so the node's own fill, hover and selection stay visible beneath it;
 * the breath is a ring just outside the edge. Both are decoration: rotation and opacity only, no
 * pointer events, and hidden under reduced motion so the node falls back to its still look.
 */
const orbit =
  "pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] bg-[color-mix(in_srgb,var(--c)_28%,transparent)] p-[1.5px] [mask-clip:content-box,border-box] [mask-composite:exclude] [mask-image:linear-gradient(#000_0_0),linear-gradient(#000_0_0)] before:absolute before:top-1/2 before:left-1/2 before:aspect-square before:w-[220%] before:-translate-1/2 before:bg-[conic-gradient(from_0deg,transparent_0_62%,var(--c)_100%)] before:content-[''] motion-reduce:hidden";
const breath =
  'pointer-events-none absolute -inset-px rounded-[calc(var(--radius-control)+1px)] border border-(--c) opacity-[0.12] shadow-[0_0_14px_1px_color-mix(in_srgb,var(--c)_50%,transparent)] group-focus-visible:hidden motion-reduce:hidden';

const edges: Partial<Record<RunState, string>> = {
  run: cx(orbit, '[--c:var(--color-acc)] before:animate-orbit'),
  wait: cx(orbit, '[--c:var(--color-acc-deep)] before:animate-orbit-slow'),
  need: cx(breath, '[--c:var(--color-warn)] animate-breathe-fast'),
  stall: cx(breath, '[--c:var(--color-crit)] animate-breathe'),
};

export interface SessionNodeProps {
  readonly id: string;
  /** The agent's name. */
  readonly name: string;
  /** What the session is doing: its title. */
  readonly title: string;
  readonly state: RunState;
  /** When the session started, ISO text. */
  readonly startedAt: string;
  /** The session's own spend, as dollars; null until the tree that holds its cost has loaded. */
  readonly cost: string | null;
  readonly stale: boolean;
  /** A project lead: carries the "Lead" badge and a bar along its top edge. */
  readonly lead: boolean;
  /** A session with no project drawn among others (not the chief row): carries the "no project" chip. */
  readonly noProject?: boolean;
  readonly selected: boolean;
  /** Where it sits on the canvas, in world units; omitted for a node drawn in the page's flow. */
  readonly at?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  /** Appeared after the page loaded: fades in as its line lands. */
  readonly arrived?: boolean;
  readonly onSelect?: (id: string) => void;
}

/**
 * One session on the Running canvas: its state mark, agent, age, what it is doing, spend and state
 * word. The tint and ring repeat the state for anyone who cannot tell the marks apart; a finished
 * session is dimmed. A press on it claims the pointer, so only empty canvas pans.
 */
export const SessionNode = ({
  id,
  name,
  title,
  state,
  startedAt,
  cost,
  stale,
  lead,
  noProject = false,
  selected,
  at,
  arrived = false,
  onSelect,
}: SessionNodeProps): ReactElement => {
  const finished = isFinished(state);
  const edge = edges[state];
  const select = (): void => onSelect?.(id);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select();
    }
  };
  return (
    <div
      role="button"
      tabIndex={onSelect === undefined ? -1 : 0}
      aria-pressed={onSelect === undefined ? undefined : selected}
      aria-label={`${name}, ${stateInfo[state].label}${lead ? ', project lead' : ''}${noProject ? ', no project' : ''}`}
      data-session={id}
      data-state={state}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => event.stopPropagation()}
      onClick={select}
      onKeyDown={onKeyDown}
      style={at === undefined ? undefined : { left: at.x, top: at.y, width: at.w, height: at.h }}
      className={cx(
        'group z-[2] grid content-start gap-[5px] rounded-control px-[11px] pt-[9px] pb-2 outline-none focus-visible:ring-1 focus-visible:ring-acc',
        at === undefined ? 'relative w-[260px] max-w-full justify-self-start' : 'absolute',
        onSelect === undefined ? 'cursor-default' : 'cursor-pointer',
        surface(state, selected),
        finished && (selected ? 'opacity-85' : 'opacity-55'),
        lead &&
          "before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:rounded-t-control before:bg-faint before:content-['']",
        arrived && 'animate-node-in',
      )}
    >
      {edge === undefined ? null : <span aria-hidden="true" className={edge} />}
      <div className="flex h-[15px] min-w-0 items-center gap-[7px]">
        <SessionGlyph state={state} />
        <b className="min-w-0 flex-1 truncate text-ui leading-[1.15] font-medium tracking-[-0.005em]">
          {name}
        </b>
        {lead ? (
          <Tooltip content={LEAD_TIP}>
            <Badge tabIndex={0} size="sm">
              Lead
            </Badge>
          </Tooltip>
        ) : null}
        <span className="flex-none font-mono text-meta leading-none text-faint">
          <Age since={startedAt} />
        </span>
      </div>
      <div className="line-clamp-2 h-8 overflow-hidden text-small leading-[1.35] text-dim">
        {title}
      </div>
      <div className="flex justify-between gap-2 font-mono text-[10.5px] leading-none whitespace-nowrap text-faint">
        <span className="inline-flex items-center gap-1.5">
          {cost ?? ''}
          {noProject ? <Badge size="sm">no project</Badge> : null}
        </span>
        <span className="inline-flex items-center gap-1">
          {stale ? (
            <Tooltip content={STALE_TIP}>
              <span tabIndex={0} className="inline-grid text-dim">
                <StaleMark />
              </span>
            </Tooltip>
          ) : null}
          {stateInfo[state].label}
        </span>
      </div>
    </div>
  );
};
