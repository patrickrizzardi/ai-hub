import { useState } from 'react';

import { useRootSessions, useSessionsByIds } from '../sessions/api/boundedReads';
import type { SessionView } from '../sessions/api/types';
import type { LiveStore } from '../sessions/logic/liveStore';
import { createLiveStore } from '../sessions/logic/liveStore';
import { lastActivityAt } from '../sessions/logic/sessionList';
import type { OpenSession } from '../sessions/useOpenSession';
import { useOpenSession } from '../sessions/useOpenSession';
import type { SessionActions } from '../sessions/useSessionActions';
import { useSessionActions } from '../sessions/useSessionActions';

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

const recency = (session: SessionView): number => Date.parse(lastActivityAt(session));

/**
 * The session the viewer chats with, and the socket that sends to it. `onAnswered` runs when the hub
 * answers a send: the viewer reads its artifact again, which is
 * how the marks that went with the message turn to "Sent".
 */
export const useSessionChat = (
  createdBySessionId: string | null,
  chatSessionId: string | null,
  onAnswered: () => void,
): SessionChat => {
  const [picked, setPicked] = useState<string | null>(null);
  const [store] = useState(createLiveStore);
  const roots = useRootSessions().data ?? [];
  const wanted = [createdBySessionId, chatSessionId].filter((id) => id !== null);
  const makers = useSessionsByIds(wanted).data ?? [];
  const every = [
    ...makers.filter((maker) => !roots.some((root) => root.id === maker.id)),
    ...roots,
  ];
  const madeBy =
    every.find((session) => session.id === (chatSessionId ?? createdBySessionId))?.id ?? null;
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
    onAnswered,
  });
  const pick = (id: string): void => {
    setPicked(id === madeBy ? null : id);
  };
  return { sessions: every, madeBy, sessionId, pick, open, store, actions };
};
