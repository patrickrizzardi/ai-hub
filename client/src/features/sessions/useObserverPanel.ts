import { useState } from 'react';

import type { AgentNode } from '@/components/ui/AgentTree';

import { useAgents } from '../library/api/queries';
import type { ObserverView, SessionTreeEntry } from './api/types';
import type { AgentFilter, RowRole } from './logic/filterTree';
import {
  hiddenWatchedCount,
  isTreeSettled,
  lookingBadge,
  observersOf,
  stripFinished,
  stripShows,
  watchedSessionIds,
  withObserverMarks,
} from './logic/observers';

export interface ObserverPanel {
  readonly observers: ReadonlyArray<ObserverView>;
  /** The observer whose session the pane has open, if any. */
  readonly open: ObserverView | undefined;
  /** The observer whose marks the tree shows: the one hovered or highlighted in the strip, else the open one. */
  readonly marking: ObserverView | undefined;
  /** The tree's rows, with the marking observer's marks and each row's suggestion count. */
  readonly nodes: Array<AgentNode>;
  readonly markedBelow: number;
  /** How many sessions the marking observer watches that the filter hides. */
  readonly hiddenWatched: number;
  readonly showStrip: boolean;
  readonly finished: boolean;
  /** "1 observer looking" for the header, null while none is. */
  readonly lookingText: string | null;
  readonly namesOf: (observer: ObserverView) => ReadonlyArray<string>;
  readonly preview: (sessionId: string | null) => void;
}

/** What the Agents pane shows of the tree's observers: the strip, the marks on the rows, the header badge. */
export const useObserverPanel = ({
  tree,
  selectedId,
  filter,
  roles,
  rows,
}: {
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly selectedId: string;
  readonly filter: AgentFilter;
  readonly roles: ReadonlyMap<string, RowRole>;
  /** The rows the filter lets through, before any mark. */
  readonly rows: ReadonlyArray<AgentNode>;
}): ObserverPanel => {
  const agents = useAgents();
  const [previewed, setPreviewed] = useState<string | null>(null);
  const observers = observersOf(tree);
  const settled = isTreeSettled(tree);
  const open = observers.find((observer) => observer.sessionId === selectedId);
  const marking = observers.find(
    (observer) => observer.sessionId === (previewed ?? open?.sessionId),
  );
  const watched = marking === undefined ? null : watchedSessionIds(tree, marking);
  const nodes = withObserverMarks(
    rows,
    tree,
    marking === undefined || watched === null
      ? null
      : { observerName: marking.agentName, sessionIds: watched },
  );
  return {
    observers,
    open,
    marking,
    nodes,
    markedBelow: nodes.filter((node) => node.watchedBy !== undefined).length,
    hiddenWatched: watched === null ? 0 : hiddenWatchedCount(watched, roles),
    showStrip: stripShows(filter, observers, settled),
    finished: stripFinished(observers, settled),
    lookingText: lookingBadge(observers),
    namesOf: (observer) =>
      observer.watches.map(
        (agentId) => agents.data?.find((agent) => agent.id === agentId)?.name ?? 'an agent',
      ),
    preview: setPreviewed,
  };
};
