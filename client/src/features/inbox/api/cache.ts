import type { QueryClient } from '@tanstack/react-query';
import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';

import { inBackground } from '@/lib/background';

/** Every key the Inbox caches under; one place, so a swap and a fetch never disagree. */
export const inboxKeys = {
  all: ['inbox'] as const,
  /** Every library change request, pending and decided: the list and the top bar's badge. */
  list: ['inbox', 'list'] as const,
  pending: ['inbox', 'pending'] as const,
  detail: (id: number) => ['inbox', 'detail', id] as const,
  /** Who a rule or runbook change reaches, before and after (GET /library-changes/:id/reach). */
  reach: (id: number) => ['inbox', 'reach', id] as const,
  /** The cards waiting on the owner (GET /board/waiting). */
  waiting: ['inbox', 'waiting'] as const,
  /** Cards that left the waiting list this session, for the Decided group. */
  answered: ['inbox', 'answered'] as const,
  /** Every read of the open rule cards, whatever waiting cards it was made for. */
  ruleCardsAll: ['inbox', 'ruleCards'] as const,
  /** The open unimportable-rule cards (GET /rule-sync/unimportable), read again as the waiting cards change. */
  ruleCards: (waitingIds: string) => ['inbox', 'ruleCards', waitingIds] as const,
  /** The open rule-sync conflicts (GET /rule-sync/conflicts), read again as the waiting conflict cards change. */
  ruleConflicts: (conflictCardIds: string) => ['inbox', 'ruleConflicts', conflictCardIds] as const,
  /** What the problems of one rule card would be with these fields (POST .../check). */
  ruleCheck: (taskId: number, fields: string) => ['inbox', 'ruleCheck', taskId, fields] as const,
  /** What the owner did to a rule card this session: the fix result or the dismissal, kept past the card's leaving the list. */
  ruleOutcome: (taskId: number) => ['inbox', 'ruleOutcome', taskId] as const,
  /** The title of the plan a card belongs to. */
  plan: (id: number) => ['inbox', 'plan', id] as const,
};

/** The list shape of a request whole: the entry is the detail without its diff inputs. */
export const entryOf = (detail: LibraryChangeDetail): LibraryChangeEntry => {
  const {
    base: _base,
    proposed: _proposed,
    current: _current,
    stale: _stale,
    blocker: _blocker,
    impact: _impact,
    ...entry
  } = detail;
  return entry;
};

/** The order the server lists in: last written to first, the later id first among equal times. */
const newestFirst = (a: LibraryChangeEntry, b: LibraryChangeEntry): number =>
  Date.parse(b.revisedAt) - Date.parse(a.revisedAt) || b.id - a.id;

/**
 * Puts `entry` into a cached list in place of the entry with its id, or where it belongs in the
 * newest-first order when it is new. A list not loaded yet stays unloaded: its first read holds
 * the entry.
 */
export const upsertEntry = (
  list: ReadonlyArray<LibraryChangeEntry> | undefined,
  entry: LibraryChangeEntry,
): Array<LibraryChangeEntry> | undefined => {
  if (list === undefined) {
    return undefined;
  }
  const rest = list.filter((held) => held.id !== entry.id);
  return [...rest, entry].sort(newestFirst);
};

const putEntry = (client: QueryClient, entry: LibraryChangeEntry): void => {
  client.setQueryData<Array<LibraryChangeEntry>>(inboxKeys.list, (list) =>
    entry.inChat || entry.held
      ? list?.filter((listed) => listed.id !== entry.id)
      : upsertEntry(list, entry),
  );
  client.setQueryData<Array<LibraryChangeEntry>>(inboxKeys.pending, (list) =>
    entry.inChat || entry.held || entry.status !== 'pending'
      ? list?.filter((listed) => listed.id !== entry.id)
      : upsertEntry(list, entry),
  );
};

/**
 * Swaps a request the user's own decision answered with into the list and its own detail, with no
 * refetch: the answer is the request whole.
 */
export const swapChange = (client: QueryClient, detail: LibraryChangeDetail): void => {
  client.setQueryData<LibraryChangeDetail>(inboxKeys.detail(detail.id), detail);
  putEntry(client, entryOf(detail));
};

/**
 * A request created or decided elsewhere (an agent's tool call, a replacement, a decision from
 * another window), pushed as a `libraryChange` rowUpdated: the entry goes into the list, and an
 * open detail reads the request again, since the entry carries neither its diff nor whether it is
 * stale. A list read still in flight was built before the push and would put the older list back
 * over it, so that read is started again, after the push.
 */
export const applyPushedEntry = (client: QueryClient, entry: LibraryChangeEntry): void => {
  // a request that waits only in its session's chat is not the Inbox's: it stays out of the list,
  // and one that moved to the Inbox from there comes in here when it is pushed again
  putEntry(client, entry);
  for (const queryKey of [inboxKeys.list, inboxKeys.pending]) {
    if (client.isFetching({ queryKey }) > 0) {
      inBackground(client.invalidateQueries({ queryKey }));
    }
  }
  inBackground(client.invalidateQueries({ queryKey: inboxKeys.detail(entry.id) }));
};
