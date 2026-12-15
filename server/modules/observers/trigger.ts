import Session from '../../database/models/Session';
import { onWordsStored } from '../claude/sessionStore';
import { observersOf } from '../org/reach';
import { isBusy, onSettled } from '../sessions/turns';
import { lookGateOf } from './lookGate';
import { look } from './look';
import { observerRowOf, observerRowOfSession } from './store';
import type { ObserverKey } from './store';
import { treeRootOf } from './tree';

const WATCHED_MODES: ReadonlyArray<string> = ['work', 'brief'];

const failed =
  (what: string) =>
  (error: unknown): void => {
    console.error(what, error);
  };

const observerIsBusy = async (key: ObserverKey): Promise<boolean> => {
  const row = await observerRowOf(key);
  return row !== null && isBusy(row.sessionId);
};

const lookGate = lookGateOf(look, observerIsBusy);

const keysWatching = async (sessionId: string): Promise<Array<ObserverKey>> => {
  const session = await Session.findByPk(sessionId, { attributes: ['userId', 'agentId', 'mode'] });
  if (
    session === null ||
    session.userId === null ||
    session.agentId === null ||
    !WATCHED_MODES.includes(session.mode)
  ) {
    return [];
  }
  const { userId, agentId } = session;
  const observers = await observersOf(userId, agentId);
  if (observers.length === 0) return [];
  const rootSessionId = await treeRootOf(userId, sessionId);
  if (rootSessionId === null) return [];
  return observers.map((observerAgentId) => ({ userId, observerAgentId, rootSessionId }));
};

const watchedSessionMoved = async (
  sessionId: string,
  fire: (key: ObserverKey) => Promise<void>,
): Promise<void> => {
  await Promise.all(
    (await keysWatching(sessionId)).map(async (key) =>
      fire(key).catch(failed(`Observer ${key.observerAgentId} could not look at ${sessionId}`)),
    ),
  );
};

const observerSettled = async (sessionId: string): Promise<void> => {
  const row = await observerRowOfSession(sessionId);
  if (row === null) return;
  await lookGate.resumeIfWaiting(row);
};

const rerunRequested = new Map<string, boolean>();

const looksInFlight = new Set<Promise<void>>();

export const observerLooksInFlight = (): Array<Promise<void>> => [...looksInFlight];

const noteWordsStored = (sessionId: string): void => {
  if (rerunRequested.has(sessionId)) {
    rerunRequested.set(sessionId, true);
    return;
  }
  rerunRequested.set(sessionId, false);
  const looking: Promise<void> = (async (): Promise<void> => {
    do {
      rerunRequested.set(sessionId, false);
      await watchedSessionMoved(sessionId, lookGate.fireWhenWordsStored).catch(
        failed(`Observers of session ${sessionId} failed`),
      );
    } while (rerunRequested.get(sessionId) === true);
    rerunRequested.delete(sessionId);
  })()
    .catch(failed(`Observers of session ${sessionId} failed`))
    .finally(() => looksInFlight.delete(looking));
  looksInFlight.add(looking);
};

let watching = false;

export const watchObservers = (): void => {
  if (watching) return;
  watching = true;
  onWordsStored(noteWordsStored);
  onSettled(async (sessionId) => {
    await observerSettled(sessionId);
    await watchedSessionMoved(sessionId, lookGate.fire);
  });
};
