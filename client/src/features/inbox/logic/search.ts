import { matchesSearch } from '../../library/logic/libraryLists';
import type { SearchedId } from '../../library/logic/libraryLists';
import { outcomeLabels } from '../../scheduler/logic/history';
import type { InboxItem } from './items';
import { authorNames, changeSummary, kindWord, operationWord } from './present';
import { askerName } from './waiting';

/** The names the Inbox's rows show for the ids an item holds, so a search finds what a row reads. */
export interface InboxNames {
  readonly agentName: (agentId: number) => string;
  /** "no project" for null. */
  readonly projectName: (projectId: number | null) => string;
}

/** The title a notes cleanup's row shows. */
export const cleanupRowTitle = (
  cleanup: { readonly projectId: number | null },
  names: InboxNames,
): string => `Cleanup of its always-on notes in ${names.projectName(cleanup.projectId)}`;

/**
 * Everything an item's row shows that a search reads: the title, the proposer, the kind and
 * operation words, and every id it carries (its own, and its target's for a change). Never an
 * item's body: the list holds no more than the row.
 */
const searchedOf = (item: InboxItem, names: InboxNames): ReadonlyArray<string | SearchedId> => {
  if (item.kind === 'change') {
    const { entry } = item;
    return [
      changeSummary(entry),
      entry.targetName,
      authorNames(entry),
      'change',
      kindWord(entry.kind),
      operationWord(entry.operation),
      entry.status,
      { id: entry.id },
      ...(entry.targetId === null ? [] : [{ id: entry.targetId }]),
    ];
  }
  if (item.kind === 'approval') {
    return [
      item.asked.title,
      askerName(item.asked),
      names.projectName(item.asked.projectId),
      'approval',
      'card',
      { id: item.asked.id },
    ];
  }
  if (item.kind === 'cleanup') {
    return [
      cleanupRowTitle(item.cleanup, names),
      names.agentName(item.cleanup.agentId),
      'notes cleanup',
      item.cleanup.status,
      { id: item.cleanup.id },
    ];
  }
  const { run } = item;
  return [
    run.jobName,
    run.agentName,
    run.projectName ?? 'no project',
    ...(run.outcome === null ? [] : [outcomeLabels[run.outcome]]),
    'scheduled job',
    'run',
    { id: run.id },
  ];
};

/** True when the query (empty matches all) finds the item: its row text, its words or one of its ids. */
export const inboxItemMatches = (query: string, item: InboxItem, names: InboxNames): boolean =>
  matchesSearch(query, ...searchedOf(item, names));

/** O(items * fields) time: the items a query finds, in their order. An empty query keeps all. */
export const searchInbox = (
  items: ReadonlyArray<InboxItem>,
  query: string,
  names: InboxNames,
): Array<InboxItem> => items.filter((item) => inboxItemMatches(query, item, names));

/** The kinds an item can be filtered to. */
export type InboxFilter = 'all' | InboxItem['kind'];

const inKind = (item: InboxItem, kind: InboxFilter): boolean =>
  kind === 'all' || item.kind === kind;

/** What the Inbox list shows for a query and a chosen kind. */
export interface InboxView {
  /** What waits and what was decided, both narrowed by the query and the kind. */
  readonly waiting: ReadonlyArray<InboxItem>;
  readonly decided: ReadonlyArray<InboxItem>;
  /** How many items of the chosen kind the query looked through, waiting and decided. */
  readonly searched: number;
  /** How many items of any kind the query finds, waiting and decided. */
  readonly foundInAllKinds: number;
  /** A chip's count: with a query what it finds, waiting and decided; without one what waits. */
  readonly count: (kind: InboxFilter) => number;
}

/** O(items * fields) time: the list's rows and counts for `query`, an empty one searching nothing. */
export const viewOfInbox = (
  all: { readonly open: ReadonlyArray<InboxItem>; readonly decided: ReadonlyArray<InboxItem> },
  query: string,
  names: InboxNames,
  filter: InboxFilter,
): InboxView => {
  const searching = query.trim() !== '';
  const found = {
    open: searchInbox(all.open, query, names),
    decided: searchInbox(all.decided, query, names),
  };
  const foundAll = [...found.open, ...found.decided];
  return {
    waiting: found.open.filter((item) => inKind(item, filter)),
    decided: found.decided.filter((item) => inKind(item, filter)),
    searched: [...all.open, ...all.decided].filter((item) => inKind(item, filter)).length,
    foundInAllKinds: foundAll.length,
    count: (kind) => (searching ? foundAll : all.open).filter((item) => inKind(item, kind)).length,
  };
};
