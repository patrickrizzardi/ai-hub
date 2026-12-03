import { useEffect, useRef, useState } from 'react';

import { useOauthStatus } from '../api/queries';
import type { ConnectAttempt } from './connectionState';
import type { McpServerView } from '@shared/validation/McpServer';

/** How long the hub keeps a Connect open (oauthFlows): the wait ends then, whatever the tab does. */
const CONNECT_WINDOW_MS = 10 * 60_000;

export interface ConnectFlow {
  readonly attempt: ConnectAttempt | null;
  readonly waitEnded: 'timeout' | 'stopped' | null;
  /** A Connect was started: the wait begins, against the result the server holds now. */
  readonly begin: (resultAtStart: string | null, authorizeUrl: string | null) => void;
  /** The owner stopped waiting. */
  readonly stop: () => void;
  /** The provider's address of the Connect this dialog started, for Open sign-in again. */
  readonly authorizeUrl: string | null;
}

/**
 * The wait for a Connect that is open in another tab. It is Connecting from the start until the
 * server pushes a newer result (connectionOf), it runs out after the 10 minutes the hub keeps the
 * flow (from the hub's own `pendingUntil` once known), or the owner stops it. A dialog opened while
 * a Connect started earlier is still open joins that wait.
 */
export const useConnectFlow = (server: McpServerView | null, watching: boolean): ConnectFlow => {
  const [attempt, setAttempt] = useState<ConnectAttempt | null>(null);
  const [waitEnded, setWaitEnded] = useState<'timeout' | 'stopped' | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const status = useOauthStatus(watching && server !== null ? server.id : null);
  // an answer cached from an earlier open of the dialog may be of a Connect that has finished since:
  // only one read after this dialog mounted says whether a Connect is open now
  const pendingUntil = status.isFetchedAfterMount ? (status.data?.pendingUntil ?? null) : null;
  const resultAt = useRef<string | null>(null);
  resultAt.current = server?.oauthConnectResult?.at ?? null;

  useEffect(() => {
    if (attempt === null && waitEnded === null && pendingUntil !== null) {
      if (Date.parse(pendingUntil) > Date.now()) {
        setAttempt({ resultAtStart: resultAt.current, startedAt: Date.now() });
      }
    }
  }, [attempt, waitEnded, pendingUntil]);

  useEffect(() => {
    if (attempt === null || waitEnded !== null) {
      return undefined;
    }
    // a pendingUntil from before this Connect began is an older flow's: it never ends this wait
    const known = pendingUntil === null ? 0 : Date.parse(pendingUntil);
    const endsAt = known > attempt.startedAt ? known : attempt.startedAt + CONNECT_WINDOW_MS;
    const timer = setTimeout(() => setWaitEnded('timeout'), Math.max(0, endsAt - Date.now()));
    return (): void => clearTimeout(timer);
  }, [attempt, waitEnded, pendingUntil]);

  return {
    attempt,
    waitEnded,
    authorizeUrl,
    begin: (resultAtStart, address) => {
      setAttempt({ resultAtStart, startedAt: Date.now() });
      setWaitEnded(null);
      setAuthorizeUrl(address);
    },
    stop: () => setWaitEnded('stopped'),
  };
};
