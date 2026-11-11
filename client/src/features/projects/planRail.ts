import type { BoardView, TaskView } from '@shared/validation/Board';

import { ATTENTION } from '@/features/org/running/runStates';
import type { RunningSession } from '@/features/org/running/useRunning';
import { isWaiting } from '@/lib/cards';

import type { Progress } from '../plan/logic/tree';
import { cardsUnder, progressOf, shownTree } from '../plan/logic/tree';

/*
 * The Overview's plans rail, built from one project's board (GET /board?project=<id>) and the
 * running sessions: an entry for all of the project's cards, one for each plan that is not
 * cancelled (with the cards of the plans under it), and one for the cards in no plan.
 */

/** Which cards the Overview's board draws. */
export type PlanPick =
  | { readonly kind: 'all' }
  | { readonly kind: 'none' }
  | { readonly kind: 'plan'; readonly id: number };

export const allPlans: PlanPick = { kind: 'all' };

/** The tone of an entry's state line: cyan while work runs, amber when it needs the owner. */
export type RailTone = 'run' | 'need' | 'wait' | 'done';

export interface RailEntry {
  /** Unique among the entries, and stable while the plan lives. */
  readonly key: string;
  readonly pick: PlanPick;
  readonly name: string;
  readonly cards: ReadonlyArray<TaskView>;
  readonly progress: Progress;
  readonly tone: RailTone;
  /** One line: who is working, what needs the owner, or that nothing has started. */
  readonly state: string;
}

const planned = (task: TaskView): boolean => task.planId !== null;

/** Whether a card wants the owner: an approval waiting on them, or its session asking or stalled. */
const wantsOwner = (card: TaskView, sessions: ReadonlyMap<string, RunningSession>): boolean => {
  if (isWaiting(card)) {
    return true;
  }
  const session =
    card.acceptedSessionId === null ? undefined : sessions.get(card.acceptedSessionId);
  return session !== undefined && ATTENTION.has(session.state);
};

/** The state line of a set of cards, the most pressing thing first. */
export const stateOf = (
  cards: ReadonlyArray<TaskView>,
  sessions: ReadonlyMap<string, RunningSession>,
): { readonly tone: RailTone; readonly text: string } => {
  const counted = cards.filter((card) => card.status !== 'cancelled');
  const asking = counted.filter((card) => wantsOwner(card, sessions));
  const [first] = asking;
  if (first !== undefined) {
    return {
      tone: 'need',
      text: asking.length === 1 ? `Needs you · ${first.title}` : `${asking.length} need you`,
    };
  }
  const working = counted.filter((card) => card.status === 'inProgress');
  const [one] = working;
  if (one !== undefined) {
    const agents = new Set(working.map((card) => card.assignedAgent?.name ?? null));
    const [name] = [...agents];
    return {
      tone: 'run',
      text:
        working.length === 1 && name !== undefined && name !== null
          ? `${name} working`
          : `${working.length} working`,
    };
  }
  const reviewing = counted.filter(
    (card) => card.status === 'needsReview' || card.status === 'inReview',
  );
  if (reviewing.length > 0) {
    return { tone: 'run', text: `${reviewing.length} in review` };
  }
  const done = counted.filter((card) => card.status === 'done').length;
  if (counted.length > 0 && done === counted.length) {
    return { tone: 'done', text: 'All done' };
  }
  const started = counted.some((card) => card.status !== 'backlog' && card.status !== 'queued');
  return { tone: 'wait', text: started ? 'Nothing running' : 'Not started' };
};

const entryOf = (
  head: Pick<RailEntry, 'key' | 'pick' | 'name'>,
  cards: ReadonlyArray<TaskView>,
  sessions: ReadonlyMap<string, RunningSession>,
): RailEntry => {
  const state = stateOf(cards, sessions);
  return { ...head, cards, progress: progressOf(cards), tone: state.tone, state: state.text };
};

/**
 * The rail's entries in order: all plans, each plan that is not cancelled with the plans still
 * open before the finished ones, then the cards in no plan (only when there are some).
 */
export const railEntries = (
  board: BoardView,
  sessions: ReadonlyMap<string, RunningSession>,
): Array<RailEntry> => {
  const { tree } = shownTree(board, false);
  const plans = [...tree.nodes.values()].flatMap((node) => (node.kind === 'plan' ? [node] : []));
  const each = plans.map((node) =>
    entryOf(
      { key: node.key, pick: { kind: 'plan', id: node.plan.id }, name: node.plan.title },
      cardsUnder(tree, node.key),
      sessions,
    ),
  );
  const open = each.filter((entry) => entry.tone !== 'done');
  const finished = each.filter((entry) => entry.tone === 'done');
  const loose = board.tasks.filter((task) => !planned(task));
  return [
    entryOf({ key: 'all', pick: allPlans, name: 'All plans' }, board.tasks, sessions),
    ...open,
    ...finished,
    ...(loose.length === 0
      ? []
      : [entryOf({ key: 'none', pick: { kind: 'none' }, name: 'No plan' }, loose, sessions)]),
  ];
};

/** The ids of the cards an entry holds; null for all plans, which narrows nothing. */
export const idsOf = (entry: RailEntry): ReadonlySet<number> | null =>
  entry.pick.kind === 'all' ? null : new Set(entry.cards.map((card) => card.id));

/** The entry a pick stands for; all plans for a plan that has since left the rail. */
export const entryFor = (
  entries: ReadonlyArray<RailEntry>,
  pick: PlanPick,
): RailEntry | undefined =>
  entries.find((entry) =>
    pick.kind === 'plan'
      ? entry.pick.kind === 'plan' && entry.pick.id === pick.id
      : entry.pick.kind === pick.kind,
  ) ?? entries[0];
