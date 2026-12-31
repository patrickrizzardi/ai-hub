import { createHash, randomBytes } from 'node:crypto';
import type { SignInSession } from '../auth/sessions';
import { liveSessionById } from '../../transport/hooks/auth';
import { realClock } from '../services/keeper';
import type { Clock } from '../services/keeper';
import { SESSION_TOKEN_PATTERN } from '../../../shared/utils/patterns';

/*
 * How a browser signs in to an editor (docs/editor.md, "Signing in to an editor"). Each editor is
 * on a host of its own, where the browser never sends the hub's session cookie (host-only on the
 * hub's host, transport/sessionCookie.ts), so the hub hands the editor page a one-time ticket and the editor proxy
 * (proxy.ts) trades it for a cookie of the editor's own host:
 *
 *  1. mint: the hub's ticket route (transport/http/editor.ts), signed in as usual, mints a ticket
 *     for a ready editor of the caller's: 32 random bytes, base64url, bound to the user, the
 *     launch and the hub session the request was signed in with, usable once, for TICKET_TTL_MS.
 *     The client loads the editor's url with `?ticket=<ticket>` once.
 *  2. redeem: the proxy, given that url on the editor's host, takes the ticket out of the store
 *     whatever happens next (a ticket is never tried twice), and accepts it only unexpired, for the
 *     launch in the path, while its hub session is live.
 *  3. startSession: the proxy then opens an editor session (a second 32-byte token, of which only
 *     the SHA-256 is held) bound to the same three, sets it as the EDITOR_COOKIE on the launch's
 *     path and redirects to the url without the ticket.
 *  4. authenticate: every later request and websocket upgrade on that path is signed in by that
 *     cookie alone, while the editor session exists, names the launch in the path, and its hub
 *     session is live. The hub session is read by id (findLiveSession) at most once per
 *     HUB_SESSION_CACHE_MS per session, since the workbench sends about thirty requests on load;
 *     a session found ended drops every editor session bound to it.
 *
 * A hub session's end reaches its editors three ways: its sign-out, or a password change that ends it,
 * calls endHubSession (the logout and password routes, beside closeSessionSockets), which drops its editor sessions and tickets and closes its
 * editor windows at once; any other end (expiry, a deleted user) fails the next authenticate once
 * the cache runs out; and sweep, every SWEEP_MS from the proxy's start, closes the windows of any
 * hub session found ended, since an open websocket sends no more requests to be checked.
 *
 * An end races the reads in flight: a read of the hub session that began before endHubSession can
 * finish after it, still saying live. So endHubSession records when the session ended (on a
 * counter every read and every end takes a number from), and a read that began before that end
 * counts as ended: it writes no cache entry, and the caller it returns cannot start an editor
 * session (startSession) or open a window (windowOpened), which both check the end again. An end is
 * remembered for ENDED_KEEP_MS, far longer than a read and the synchronous steps after it.
 *
 * Everything is held in this process's memory: the proxy and the hub's routes are one process
 * (server/main.ts), and a restart ends every editor with it, so nothing here needs to outlive it.
 * Tickets past their end are dropped at each mint; at each startSession, editor sessions past their
 * hub session's end and cached reads past the cache window or the session's end are dropped, a
 * user holds at most MAX_SESSIONS_PER_USER editor sessions (their oldest goes first), and the
 * process at most MAX_SESSIONS (the oldest of the user holding the most goes first), so one user
 * signing in over and over never pushes out another's.
 */

export const EDITOR_COOKIE = 'hub_editor';
export const TICKET_TTL_MS = 30_000;
export const HUB_SESSION_CACHE_MS = 5_000;
export const SWEEP_MS = 60_000;
export const MAX_SESSIONS_PER_USER = 64;
export const MAX_SESSIONS = 1024;
export const ENDED_KEEP_MS = 60_000;

const TOKEN_PATTERN = SESSION_TOKEN_PATTERN;

export interface EditorBinding {
  userId: number;
  launchId: string;
  hubSessionId: number;
}

// A binding as a read of its hub session found it live: `hubSessionEnd` is the session's end as
// that read found it (ms since the epoch), and `readSeq` orders that read against any
// end of the session (endHubSession), so a caller from a read an end overtook is refused later.
export interface EditorCaller extends EditorBinding {
  hubSessionEnd: number;
  readSeq: number;
}

export interface EditorSignInOptions {
  clock: Clock;
  // the hub session with this id while it is live, else null (modules/auth/sessions.ts)
  liveSession: (id: number) => Promise<SignInSession | null>;
}

export interface EditorSignIn {
  // a new ticket for this binding
  mint: (binding: EditorBinding) => string;
  // the caller this ticket was minted for, the ticket consumed, when it is unexpired, for this
  // launch and its hub session is live; else null. Throws when the hub session cannot be read.
  redeem: (ticket: string, launchId: string) => Promise<EditorCaller | null>;
  // a new editor session for a redeemed caller, its token for the cookie only; null when the hub
  // session ended since the caller was read
  startSession: (caller: EditorCaller) => string | null;
  // the caller of the editor session this cookie token holds, when it is for this launch and its
  // hub session is live; else null. Throws when the hub session cannot be read.
  authenticate: (token: string | null, launchId: string) => Promise<EditorCaller | null>;
  // an editor window (a proxied websocket) open for this caller; `close` ends it when the hub
  // session ends. Returns the window's own end, or null when the hub session ended since the caller
  // was read.
  windowOpened: (caller: EditorCaller, close: () => void) => (() => void) | null;
  // the hub session ended: its tickets, editor sessions and cached read go, and its windows close
  endHubSession: (hubSessionId: number) => void;
  // reads every hub session that has a window open and ends those no longer live
  sweep: () => Promise<void>;
  // runs sweep every SWEEP_MS on the clock until the returned stop is called
  startSweeping: () => () => void;
  // how much is held, for the tests and for a look from a debugger
  held: () => { tickets: number; sessions: number; hubSessions: number; windows: number };
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

const newToken = (): string => randomBytes(32).toString('base64url');

interface Held extends EditorBinding {
  // when it stops being honoured: a ticket's TTL, an editor session's hub session's end as last read
  expiresAt: number;
}

export const createEditorSignIn = ({ clock, liveSession }: EditorSignInOptions): EditorSignIn => {
  const tickets = new Map<string, Held>();
  const sessions = new Map<string, Held>();
  const hubSessions = new Map<number, { readAt: number; session: SignInSession }>();
  const windows = new Map<number, Set<() => void>>();
  // each hub session ended lately: the number its end took, and when
  const ended = new Map<number, { seq: number; at: number }>();
  let seq = 0;

  // whether this hub session ended after the read numbered readSeq began
  const endedSince = (hubSessionId: number, readSeq: number): boolean =>
    (ended.get(hubSessionId)?.seq ?? -1) > readSeq;

  const endHubSession = (hubSessionId: number): void => {
    seq += 1;
    ended.set(hubSessionId, { seq, at: clock.now() });
    hubSessions.delete(hubSessionId);
    for (const [hash, held] of tickets) {
      if (held.hubSessionId === hubSessionId) tickets.delete(hash);
    }
    for (const [hash, held] of sessions) {
      if (held.hubSessionId === hubSessionId) sessions.delete(hash);
    }
    const open = windows.get(hubSessionId);
    windows.delete(hubSessionId);
    for (const close of open ?? []) close();
  };

  // The hub session's end while it is live, with the number of the read that found it, read again
  // once the cached read is older than HUB_SESSION_CACHE_MS or past the session's end; null, with
  // everything bound to it ended, once it is not live, and null with nothing written when an end
  // overtook the read.
  const readHubSession = async (
    hubSessionId: number,
  ): Promise<{ end: number; readSeq: number } | null> => {
    seq += 1;
    const readSeq = seq;
    const now = clock.now();
    const cached = hubSessions.get(hubSessionId);
    if (
      cached !== undefined &&
      now - cached.readAt < HUB_SESSION_CACHE_MS &&
      cached.session.expiresAt.getTime() > now
    ) {
      return { end: cached.session.expiresAt.getTime(), readSeq };
    }
    const session = await liveSession(hubSessionId);
    if (endedSince(hubSessionId, readSeq)) return null;
    if (session === null) {
      endHubSession(hubSessionId);
      return null;
    }
    hubSessions.set(hubSessionId, { readAt: now, session });
    return { end: session.expiresAt.getTime(), readSeq };
  };

  const pruneTickets = (now: number): void => {
    for (const [hash, held] of tickets) {
      if (held.expiresAt <= now) tickets.delete(hash);
    }
  };

  // The oldest editor session of this user (a Map iterates in insertion order), or undefined.
  const oldestOf = (userId: number): string | undefined => {
    for (const [hash, held] of sessions) if (held.userId === userId) return hash;
    return undefined;
  };

  // Drops what has run out, then makes room for one more editor session of `userId`.
  const pruneSessions = (now: number, userId: number): void => {
    for (const [hash, held] of sessions) {
      if (held.expiresAt <= now) sessions.delete(hash);
    }
    for (const [id, cached] of hubSessions) {
      if (
        now - cached.readAt >= HUB_SESSION_CACHE_MS ||
        cached.session.expiresAt.getTime() <= now
      ) {
        hubSessions.delete(id);
      }
    }
    for (const [id, end] of ended) {
      if (now - end.at >= ENDED_KEEP_MS) ended.delete(id);
    }
    const perUser = new Map<number, number>();
    for (const held of sessions.values()) {
      perUser.set(held.userId, (perUser.get(held.userId) ?? 0) + 1);
    }
    if ((perUser.get(userId) ?? 0) >= MAX_SESSIONS_PER_USER) {
      const oldest = oldestOf(userId);
      if (oldest !== undefined) sessions.delete(oldest);
    }
    if (sessions.size >= MAX_SESSIONS) {
      const [heaviest] = [...perUser].sort((a, b) => b[1] - a[1])[0] ?? [];
      const oldest = heaviest === undefined ? undefined : oldestOf(heaviest);
      if (oldest !== undefined) sessions.delete(oldest);
    }
  };

  const callerOf = (
    held: EditorBinding,
    { end, readSeq }: { end: number; readSeq: number },
  ): EditorCaller => ({
    userId: held.userId,
    launchId: held.launchId,
    hubSessionId: held.hubSessionId,
    hubSessionEnd: end,
    readSeq,
  });

  const sweep = async (): Promise<void> => {
    await Promise.all(
      [...windows.keys()].map(async (hubSessionId) => {
        if ((await liveSession(hubSessionId)) === null) endHubSession(hubSessionId);
      }),
    );
  };

  return {
    mint: (binding) => {
      const now = clock.now();
      pruneTickets(now);
      const ticket = newToken();
      tickets.set(hashOf(ticket), { ...binding, expiresAt: now + TICKET_TTL_MS });
      return ticket;
    },

    redeem: async (ticket, launchId) => {
      if (!TOKEN_PATTERN.test(ticket)) return null;
      const hash = hashOf(ticket);
      const held = tickets.get(hash);
      tickets.delete(hash);
      if (held === undefined || held.expiresAt <= clock.now() || held.launchId !== launchId) {
        return null;
      }
      const read = await readHubSession(held.hubSessionId);
      return read === null ? null : callerOf(held, read);
    },

    startSession: (caller) => {
      if (endedSince(caller.hubSessionId, caller.readSeq)) return null;
      const now = clock.now();
      pruneSessions(now, caller.userId);
      const token = newToken();
      sessions.set(hashOf(token), {
        userId: caller.userId,
        launchId: caller.launchId,
        hubSessionId: caller.hubSessionId,
        // the end the redeem's own read found; the cache may already have let that read go
        expiresAt: caller.hubSessionEnd,
      });
      return token;
    },

    authenticate: async (token, launchId) => {
      if (token === null || !TOKEN_PATTERN.test(token)) return null;
      const held = sessions.get(hashOf(token));
      if (held?.launchId !== launchId) return null;
      const read = await readHubSession(held.hubSessionId);
      if (read === null) return null;
      // the hub session slides (modules/auth/sessions.ts renewSession); so does this one
      held.expiresAt = read.end;
      return callerOf(held, read);
    },

    windowOpened: (caller, close) => {
      if (endedSince(caller.hubSessionId, caller.readSeq)) return null;
      const { hubSessionId } = caller;
      const open = windows.get(hubSessionId) ?? new Set<() => void>();
      windows.set(hubSessionId, open);
      open.add(close);
      return () => {
        open.delete(close);
        if (open.size === 0 && windows.get(hubSessionId) === open) windows.delete(hubSessionId);
      };
    },

    endHubSession,

    sweep,

    startSweeping: () => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;
      const next = (): void => {
        if (stopped) return;
        timer = clock.setTimeout(() => {
          sweep()
            .catch((error: unknown) => {
              console.error("The editor sign-in's sweep of ended sessions failed", error);
            })
            .finally(next);
        }, SWEEP_MS);
        // the sweep alone never keeps the process running
        if (typeof timer === 'object' && 'unref' in timer) timer.unref();
      };
      next();
      return () => {
        stopped = true;
        if (timer !== null) clock.clearTimeout(timer);
      };
    },

    held: () => ({
      tickets: tickets.size,
      sessions: sessions.size,
      hubSessions: hubSessions.size,
      windows: [...windows.values()].reduce((sum, open) => sum + open.size, 0),
    }),
  };
};

/*
 * The cookie value of EDITOR_COOKIE in a Cookie header, or null. With more than one in the header
 * the first counts: the browser sends the longest path first, which is this launch's.
 */
export const editorTokenOf = (cookieHeader: string | undefined): string | null => {
  if (cookieHeader === undefined) return null;
  for (const pair of cookieHeader.split(';')) {
    const at = pair.indexOf('=');
    if (at !== -1 && pair.slice(0, at).trim() === EDITOR_COOKIE) return pair.slice(at + 1).trim();
  }
  return null;
};

/*
 * The Set-Cookie line for an editor session on a launch: the editor's own host only (no Domain),
 * that launch's path only, never readable by a script (HttpOnly), and for as long as the browser
 * runs: the hub decides when it stops being honoured. The editor page is framed by the hub's page,
 * a page of another site, so the cookie must be SameSite=None to be set and sent inside that frame,
 * which a browser accepts only with Secure; Partitioned keeps it to the hub's page as the top-level
 * site (CHIPS), the only place the editor is framed. Measured per browser:
 * .claude/spikes/editor-cookie-findings.md.
 */
export const editorCookie = (token: string, launchId: string): string =>
  `${EDITOR_COOKIE}=${token}; Path=/${launchId}/; HttpOnly; SameSite=None; Secure; Partitioned`;

let instance: EditorSignIn | null = null;

// The hub's one store, shared by the ticket route and the editor proxy.
export const editorSignIn = (): EditorSignIn => {
  instance ??= createEditorSignIn({ clock: realClock, liveSession: liveSessionById });
  return instance;
};
