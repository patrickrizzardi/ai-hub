import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { inBackground } from '@/lib/background';

import { useAllSessions } from '../sessions/api/queries';
import type { SessionView } from '../sessions/api/types';
import type { LiveStore } from '../sessions/logic/liveStore';
import { createLiveStore } from '../sessions/logic/liveStore';
import type { OpenSession } from '../sessions/useOpenSession';
import { useOpenSession } from '../sessions/useOpenSession';
import type { SessionActions } from '../sessions/useSessionActions';
import { useSessionActions } from '../sessions/useSessionActions';
import { artifactKeys } from './api/cache';

export interface SessionChat {
  readonly sessions: ReadonlyArray<SessionView>;
  /** The session that made the artifact, when it still exists. */
  readonly madeBy: string | null;
  /** The session the chat is with: Chief's pick, else the maker, else the newest. */
  readonly sessionId: string | null;
  readonly pick: (id: string) => void;
  readonly open: OpenSession;
  readonly store: LiveStore;
  readonly actions: SessionActions;
}

const recency = (session: SessionView): number =>
  Date.parse(session.lastRunAt ?? session.updatedAt);

/**
 * The session the viewer chats with, and the socket that sends to it. Reading the artifact again
 * when the hub answers a send is how the marks that went with the message turn to "Sent".
 */
export const useSessionChat = (
  artifactId: string,
  createdBySessionId: string | null,
): SessionChat => {
  const client = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [store] = useState(createLiveStore);
  const every = useAllSessions().data ?? [];
  const madeBy = every.find((session) => session.id === createdBySessionId)?.id ?? null;
  const newest = every
    .filter((session) => session.parentSessionId === null && !session.retired)
    .sort((a, b) => recency(b) - recency(a))[0]?.id;
  const sessionId = picked ?? madeBy ?? newest ?? null;
  const open = useOpenSession(sessionId);
  const actions = useSessionActions({
    store,
    follow: open.follow,
    entries: open.entries,
    draftId: null,
    onAnswered: () =>
      inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(artifactId) })),
  });
  return { sessions: every, madeBy, sessionId, pick: setPicked, open, store, actions };
};
