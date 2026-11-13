import type { QueryClient } from '@tanstack/react-query';
import type { HubSuggestionView } from '@shared/validation/HubSuggestion';

import { inBackground } from '@/lib/background';
import { applyVersioned } from '@/lib/liveCache';

/*
 * The Hub suggestions tab's cache: every suggestion (GET /hub-suggestions), newest first. A
 * suggestion written anywhere (a push, the owner's own move or card, a 409's `current`) is laid over
 * the list by applySuggestion, the one entry point for suggestion writes, under the shared version
 * rule: a row older than the one held changes nothing.
 */

export const suggestionKeys = {
  /** Every suggestion, newest first (GET /hub-suggestions). */
  list: ['hubSuggestions', 'list'] as const,
};

/** The order the server lists in: newest first, the later id first among equal times. */
const newestFirst = (a: HubSuggestionView, b: HubSuggestionView): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id;

/** A suggestion laid over the list: added when new, swapped when newer, kept otherwise. */
export const applySuggestion = (client: QueryClient, suggestion: HubSuggestionView): void => {
  client.setQueryData<Array<HubSuggestionView>>(suggestionKeys.list, (list) => {
    if (list === undefined) {
      return undefined;
    }
    const next = applyVersioned(list, suggestion, true);
    return next === null ? list : next.sort(newestFirst);
  });
  // a read still out was built before this write and would put the older list back over it
  if (client.isFetching({ queryKey: suggestionKeys.list }) > 0) {
    inBackground(client.invalidateQueries({ queryKey: suggestionKeys.list }));
  }
};
