import type { BoardPlanView, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { buttonClasses } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import { ATTENTION, formatAge, needsOwner } from '@/features/org/running/runStates';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunState } from '@/features/org/running/sessionTrees';
import type { Running, RunningSession } from '@/features/org/running/useRunning';
import type { LiveStore } from '@/features/sessions/logic/liveStore';
import { useLiveSession } from '@/features/sessions/logic/liveStore';
import { stepLine } from '@/features/sessions/logic/present';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { cardNumber } from '../board/logic/model';
import { sessionPath } from './sections';

/** The states of a session with a run open or flagged: working, waiting on an agent, or wanting you. */
const LIVE: ReadonlySet<RunState> = new Set<RunState>(['run', 'wait', 'need', 'stall']);

type DockFilter = 'live' | 'need';

const filters: ReadonlyArray<{
  readonly value: DockFilter;
  readonly label: string;
  readonly tip: string;
  readonly keeps: (node: RunningSession) => boolean;
}> = [
  {
    value: 'live',
    label: 'Live',
    tip: 'Sessions working now, waiting on an agent, or waiting on you',
    keeps: (node) => LIVE.has(node.state),
  },
  {
    value: 'need',
    label: 'Needs you',
    tip: 'Waiting for your answer, failed or stalled',
    keeps: needsOwner,
  },
];

/** Needs you first, then working, then the rest, each newest first. */
const rank = (node: RunningSession): number => {
  if (needsOwner(node)) {
    return 0;
  }
  return node.state === 'run' ? 1 : 2;
};

const recency = (node: RunningSession): string => node.session.lastRunAt ?? node.session.createdAt;

/** How long a working session has been quiet: seconds under a minute so the number moves, then minutes. */
const quietFor = (ms: number): string =>
  ms < 60_000 ? `${Math.floor(Math.max(0, ms) / 1_000)}s` : formatAge(ms);

const tileLook: Partial<Record<RunState, string>> = {
  need: 'border-warn-hair bg-warn-wash',
  stall: 'border-warn-hair bg-warn-wash',
  run: 'border-acc-dash bg-panel',
};

/** The card a session works on, as "plan · #140", else the session's own title. */
const workOf = (
  node: RunningSession,
  cards: ReadonlyArray<TaskView>,
  plans: ReadonlyArray<BoardPlanView>,
): string => {
  const card = cards.find((held) => held.acceptedSessionId === node.id);
  if (card === undefined) {
    return node.session.title ?? 'Untitled session';
  }
  const plan = plans.find((held) => held.id === card.planId);
  return `${plan === undefined ? 'No plan' : plan.title} · ${cardNumber(card.id)}`;
};

const Tile = ({
  node,
  projectId,
  work,
  live,
}: {
  readonly node: RunningSession;
  readonly projectId: number;
  readonly work: string;
  readonly live: LiveStore;
}): ReactElement => {
  const now = useNow();
  const streamed = useLiveSession(live, node.id);
  // a working session's clock counts from its last streamed event; until this page has seen one
  // (the stream starts when the page subscribes) it counts from the start of the run
  const heardAt = node.state === 'run' || node.state === 'wait' ? streamed.lastEventAt : null;
  return (
    <li
      className={cx(
        'flex w-[300px] flex-none flex-col gap-[7px] rounded-control border p-3 max-[760px]:w-[260px]',
        tileLook[node.state] ?? 'border-line bg-panel',
      )}
    >
      <div className="flex items-center gap-[7px] text-ui font-medium">
        <SessionGlyph state={node.state} />
        <span className="min-w-0 truncate">{node.agentName}</span>
        <span
          className="ml-auto font-mono text-micro font-normal text-dim"
          title={heardAt === null ? 'Since this run started' : 'Since its last activity'}
        >
          {heardAt === null ? formatAge(now - Date.parse(recency(node))) : quietFor(now - heardAt)}
        </span>
      </div>
      <div className="truncate text-small text-dim" title={work}>
        {work}
      </div>
      <div className="truncate rounded-control bg-bg px-2 py-1.5 font-mono text-meta leading-[1.45] text-prose">
        {stepLine(node.session, now, streamed, 0)}
      </div>
      <Link
        to={sessionPath(projectId, node.id)}
        aria-label={`Open ${node.agentName} in Sessions`}
        className={cx(
          buttonClasses(ATTENTION.has(node.state) ? 'warn-outline' : 'secondary', 'sm'),
          'self-start no-underline',
        )}
      >
        Open in Sessions
      </Link>
    </li>
  );
};

/**
 * The Overview's foot: the project's sessions from the running state as a row of tiles, each with
 * its agent, state, the card it is on, its latest line and a way into its conversation in the
 * Sessions tab. A working tile reads what its agent is doing from the live stream `running` follows
 * (the open tool call, Thinking, Writing its answer, else Working) and how long since it last
 * streamed anything. Live and Needs you narrow the row; neither pressed shows every session the running
 * state holds. Live is pressed to begin with.
 */
export const ActivityDock = ({
  projectId,
  running,
  cards,
  plans,
}: {
  readonly projectId: number;
  readonly running: Running;
  readonly cards: ReadonlyArray<TaskView>;
  readonly plans: ReadonlyArray<BoardPlanView>;
}): ReactElement => {
  const [filter, setFilter] = useState<DockFilter | null>('live');
  const mine = [...running.sessions.values()]
    .filter((node) => node.projectId === projectId)
    .sort((a, b) => rank(a) - rank(b) || recency(b).localeCompare(recency(a)));
  const keeps = filters.find((option) => option.value === filter)?.keeps;
  const shown = keeps === undefined ? mine : mine.filter((node) => keeps(node));
  const pending = running.status === 'pending';
  let empty = 'Nothing is running in this project. Talk to its lead to start work.';
  if (pending) {
    empty = 'Loading the sessions…';
  } else if (mine.length > 0) {
    empty = filter === 'need' ? 'Nothing needs you right now.' : 'No session is working right now.';
  }
  return (
    <section
      aria-label="Activity"
      className="flex flex-none flex-col gap-2.5 border-t border-line-solid bg-rail px-4 pt-3 pb-4"
    >
      <div role="group" aria-label="Filter activity" className="flex flex-wrap items-center gap-1">
        <h2 className="mr-2.5 text-ui font-semibold">Activity</h2>
        {filters.map((option) => (
          <FilterChip
            key={option.value}
            pressed={filter === option.value}
            onPressedChange={(pressed) => setFilter(pressed ? option.value : null)}
            count={mine.filter((node) => option.keeps(node)).length}
            tip={option.tip}
            framed
            className={cx(option.value === 'need' && 'text-warn!')}
          >
            {option.label}
          </FilterChip>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="m-0 text-label text-faint">{empty}</p>
      ) : (
        <ul aria-label="Sessions" className="m-0 flex list-none gap-2.5 overflow-x-auto p-0 pb-0.5">
          {shown.map((node) => (
            <Tile
              key={node.id}
              node={node}
              projectId={projectId}
              work={workOf(node, cards, plans)}
              live={running.live}
            />
          ))}
        </ul>
      )}
    </section>
  );
};
