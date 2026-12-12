import type { AgentNode } from '@/components/ui/AgentTree';
import { formatAgo } from '@/lib/duration';

import { observingText } from '../../org/running/observing';
import type { ObserverView, SessionTreeEntry } from '../api/types';
import type { AgentFilter, RowRole } from './filterTree';
import { filterTree, hasMatch } from './filterTree';

/** The observers watching the tree the pane is rooted at: they ride on its top session. */
export const observersOf = (tree: ReadonlyArray<SessionTreeEntry>): ReadonlyArray<ObserverView> =>
  tree[0]?.observers ?? [];

export const isLooking = (observer: ObserverView): boolean => observer.state !== 'idle';

/** Nothing in the tree is running: every session is finished, stopped or never ran. */
export const isTreeSettled = (tree: ReadonlyArray<SessionTreeEntry>): boolean =>
  !hasMatch(filterTree(tree, 'running'));

/**
 * Whether the strip shows under `filter`: Running while the tree is unsettled or an observer is
 * looking, Done once the tree has settled, All always (finished trees show it dimmed).
 */
export const stripShows = (
  filter: AgentFilter,
  observers: ReadonlyArray<ObserverView>,
  settled: boolean,
): boolean => {
  if (observers.length === 0) {
    return false;
  }
  if (filter === 'done') {
    return settled;
  }
  return filter === 'all' || !settled || observers.some(isLooking);
};

/** The tree has settled and no observer is still looking: the strip reads in the past tense. */
export const stripFinished = (observers: ReadonlyArray<ObserverView>, settled: boolean): boolean =>
  settled && !observers.some(isLooking);

export const stripTitle = (count: number, finished: boolean): string => {
  const title = finished ? 'Observed this tree' : 'Observing this tree';
  return count >= 2 ? `${title} · ${count}` : title;
};

/** "N observer looking" for the header badge; null while none is looking. */
export const lookingBadge = (observers: ReadonlyArray<ObserverView>): string | null => {
  const looking = observers.filter(isLooking).length;
  return looking === 0 ? null : `${looking} ${looking === 1 ? 'observer' : 'observers'} looking`;
};

/** "Watches A, B, C and 2 more": the sentence under an observer's name, in the past tense once finished. */
export const watchesLine = (names: ReadonlyArray<string>, finished: boolean): string =>
  `${finished ? 'Watched' : 'Watches'} ${observingText(names)}`;

/** The sessions of the tree that belong to an agent `observer` watches, both sessions of one agent included. */
export const watchedSessionIds = (
  tree: ReadonlyArray<SessionTreeEntry>,
  observer: ObserverView,
): ReadonlySet<string> =>
  new Set(
    tree
      .filter((entry) => entry.agentId !== null && observer.watches.includes(entry.agentId))
      .map((entry) => entry.id),
  );

/** How many sessions the observer watches that the filter hides: they have no row at all. */
export const hiddenWatchedCount = (
  watched: ReadonlySet<string>,
  roles: ReadonlyMap<string, RowRole>,
): number => [...watched].filter((id) => !roles.has(id)).length;

export type ObserverTone = 'looking' | 'idle' | 'paused' | 'failed' | 'finished';

export interface ObserverLine {
  readonly tone: ObserverTone;
  /** Its step line, in the words of the strip. */
  readonly step: string;
}

/**
 * What an observer is doing, for its step line: looking, between looks, paused by you or an agent,
 * its last look failed, or the tree finished. The server counts no new turns, so the line does not.
 */
export const observerLine = (
  observer: ObserverView,
  watchedNames: ReadonlyArray<string>,
  now: number,
  finished: boolean,
): ObserverLine => {
  if (observer.pause === 'paused') {
    const who = observer.hold === null || observer.hold.owner ? 'you' : 'an agent';
    return { tone: 'paused', step: `‖ Paused by ${who} · looks are held` };
  }
  if (observer.pause === 'pausing') {
    return { tone: 'paused', step: '◌ Pausing · finishing its look' };
  }
  if (isLooking(observer)) {
    return { tone: 'looking', step: `▸ Looking: new turns from ${observingText(watchedNames)}` };
  }
  if (observer.lastOutcome === 'failed') {
    return { tone: 'failed', step: '✕ Last look failed · looks again when the tree moves' };
  }
  const lastLook =
    observer.lastRunAt === null
      ? 'no look yet'
      : `last look ${formatAgo(now - Date.parse(observer.lastRunAt))}`;
  return finished
    ? { tone: 'finished', step: `Tree finished · ${lastLook}` }
    : { tone: 'idle', step: `Watching · ${lastLook}` };
};

export const suggestionCountText = (count: number): string =>
  `${count} ${count === 1 ? 'suggestion' : 'suggestions'}`;

/**
 * The tree's rows with the observer marks: the rows of the sessions `marked` names carry the
 * observer's name, and every row an observer sent a suggestion to carries its count.
 */
export const withObserverMarks = (
  nodes: ReadonlyArray<AgentNode>,
  tree: ReadonlyArray<SessionTreeEntry>,
  marked: { readonly observerName: string; readonly sessionIds: ReadonlySet<string> } | null,
): Array<AgentNode> => {
  const received = new Map(tree.map((entry) => [entry.id, entry.suggestionsReceived]));
  return nodes.map((node) => ({
    ...node,
    ...(marked?.sessionIds.has(node.id) === true ? { watchedBy: marked.observerName } : {}),
    ...((received.get(node.id) ?? 0) > 0 ? { suggestions: received.get(node.id) ?? 0 } : {}),
  }));
};

/** Whether `id` is a session the pane can show: a row of the tree, or one of its observers' sessions. */
export const isPaneSession = (tree: ReadonlyArray<SessionTreeEntry>, id: string): boolean =>
  tree.some((entry) => entry.id === id) ||
  observersOf(tree).some((observer) => observer.sessionId === id);
