import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext, useState } from 'react';

import type { ApiError } from '../library/api/http';
import { useRequestHandOff } from './api/queries';
import type { SessionView } from './api/types';

/*
 * A hand-off the owner asked for and the hub accepted, which lasts until the session's row arrives
 * with `replacedBySessionId`. The server keeps no "requested" flag, so the page keeps it: when
 * each hand-off was accepted, by session. A row that carries `replacedBySessionId` ends it, whatever
 * is held here (see `useHandingOffSince`).
 */

interface HandOffs {
  /** Epoch ms the hub accepted each session's hand-off request, by session id. */
  readonly acceptedAt: ReadonlyMap<string, number>;
  readonly accept: (sessionId: string) => void;
}

const HandOffContext = createContext<HandOffs | null>(null);

/** Holds the page's accepted hand-offs; the header and the Agents panel both read them. */
export const HandOffProvider = ({ children }: { readonly children: ReactNode }): ReactElement => {
  const [acceptedAt, setAcceptedAt] = useState<ReadonlyMap<string, number>>(new Map());
  const accept = (sessionId: string): void =>
    setAcceptedAt((held) => new Map(held).set(sessionId, Date.now()));
  return (
    <HandOffContext.Provider value={{ acceptedAt, accept }}>{children}</HandOffContext.Provider>
  );
};

const useHandOffs = (): HandOffs => {
  const held = useContext(HandOffContext);
  if (held === null) {
    throw new Error('Hand-off state is read outside a HandOffProvider');
  }
  return held;
};

/**
 * When the hub accepted this session's hand-off, while it is still being handed off; null when no
 * hand-off is on the way, or the session's row already names its successor.
 */
export const useHandingOffSince = (session: SessionView): number | null =>
  useHandingOffSinceOf()(session);

/** `useHandingOffSince` for several sessions at once, such as the rows of the Agents panel. */
export const useHandingOffSinceOf = (): ((session: SessionView) => number | null) => {
  const { acceptedAt } = useHandOffs();
  return (session) =>
    session.replacedBySessionId === null ? (acceptedAt.get(session.id) ?? null) : null;
};

export interface HandOffRequest {
  /** The request is on its way to the hub. */
  readonly pending: boolean;
  /** Why the hub refused the last request for this session, in its words; null when it did not. */
  readonly refusal: string | null;
  readonly send: () => void;
}

/**
 * The Hand off request for `session`. Success starts the page's handing-off state; a refusal (409)
 * or a failure lands in `refusal` until the next send.
 */
export const useHandOffRequest = (session: SessionView): HandOffRequest => {
  const { accept } = useHandOffs();
  const mutation = useRequestHandOff();
  // another session's refusal is not this one's, as when the panel's selected agent changes
  const refused: ApiError | null =
    mutation.variables === session.id && mutation.isError ? mutation.error : null;
  return {
    pending: mutation.isPending,
    refusal: refused?.message ?? null,
    send: () => {
      if (!mutation.isPending) {
        mutation.mutate(session.id, { onSuccess: () => accept(session.id) });
      }
    },
  };
};
