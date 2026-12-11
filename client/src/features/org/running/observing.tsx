import type { ReactElement } from 'react';

import { useOrg } from '../api/queries';
import type { OrgChart } from '../api/types';
import type { Running, RunningSession } from './useRunning';
import { pathTo } from './useRunning';

const NAMES_SHOWN = 3;

export const watchedAgentIds = (chart: OrgChart, observerAgentId: number | null): Array<number> => {
  const seatAgent = new Map(chart.seats.map((seat) => [seat.id, seat.agentId]));
  const watched = chart.lines.flatMap((line) =>
    line.kind === 'observe' && seatAgent.get(line.fromSeatId) === observerAgentId
      ? [seatAgent.get(line.toSeatId) ?? []]
      : [],
  );
  return [...new Set(watched.flat())];
};

export const observingText = (names: ReadonlyArray<string>): string => {
  if (names.length === 0) {
    return 'this tree';
  }
  if (names.length <= NAMES_SHOWN) {
    return names.join(', ');
  }
  const more = names.length - NAMES_SHOWN;
  return `${names.slice(0, NAMES_SHOWN).join(', ')} and ${more} more`;
};

export interface ObserverFacts {
  readonly names: ReadonlyArray<string>;
  readonly rootName: string | undefined;
}

export const useObserverFacts = (running: Running, node: RunningSession): ObserverFacts | null => {
  const org = useOrg();
  if (node.session.mode !== 'observe') {
    return null;
  }
  const watchedIds = org.data === undefined ? [] : watchedAgentIds(org.data, node.session.agentId);
  const watching = [...running.sessions.values()].filter(
    (other) => other.session.agentId !== null && watchedIds.includes(other.session.agentId),
  );
  const [firstWatched] = watching;
  const rootId =
    firstWatched === undefined ? undefined : [...pathTo(firstWatched.id, running.sessions)].at(-1);
  return {
    names: [...new Set(watching.map((other) => other.agentName))],
    rootName: rootId === undefined ? undefined : running.sessions.get(rootId)?.agentName,
  };
};

export const watchesText = (facts: ObserverFacts): string =>
  `Watches ${facts.rootName === undefined ? 'this' : `${facts.rootName}'s`} tree`;

export const ObservingVia = ({ facts }: { readonly facts: ObserverFacts }): ReactElement => (
  <>
    <span aria-hidden className="mr-1.5 inline-block size-[7px] rounded-round bg-line-observe" />
    <b className="font-medium">Observing</b> {observingText(facts.names)}
  </>
);
