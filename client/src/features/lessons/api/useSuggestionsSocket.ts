import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { applySuggestion, suggestionKeys } from './suggestionCache';

/**
 * Keeps the Lessons page's hub suggestions live while the page is open: a `hubSuggestion` rowUpdated
 * (one filed by an agent, or moved from another tab) is laid over the list, and every open that
 * follows a gap reads the list again over GET, so a push missed while the socket was down never
 * leaves it stale. Nothing is held once the page is closed; its next open reads afresh.
 */
export const useSuggestionsSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'hubSuggestion') {
        applySuggestion(client, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: suggestionKeys.list }));
      }
    },
  });
};
