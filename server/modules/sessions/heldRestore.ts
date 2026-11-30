import Session from '../../database/models/Session';
import { coveredByAllHold } from './allHold';
import { deleteStoredHeld, loadStoredHeld } from './heldStore';
import { isHeld } from './holdRules';
import {
  forgetRestoredHold,
  giveStarter,
  holdFlagsOf,
  holdsWithoutStarter,
  releaseDeliveries,
  restoreHold,
} from './turns';
import type { NextStart } from './holdState';

/*
 * What a hub restart does with the messages held for paused sessions (heldStore.ts keeps them):
 * restoreHeld puts each session's stored messages back into its hold, after restorePauses and
 * restoreAllPauses have restored what holds the session, so the session is as paused as before and
 * holds the same messages in the same order. A retired session holds nothing and its rows go.
 *
 * What the memory cannot be given back is the starter of the turn that delivers them (turns.ts
 * NextStart): a closure over the session's options and tools. It is built when the hold is released,
 * from the session's row as it stands then, the way dispatch.ts builds one for a continued session
 * (ensureHeldStarters, before every release). So a session whose agent or project is gone fails
 * only its own release, with the error a message to it gets, and its stored messages stay.
 *
 * A session with stored messages that nothing holds any more is one whose resume reached the
 * database but whose hand-over the process did not outlive (turns.ts handOver forgets the rows after
 * the hand-over): its messages were never read by a turn that survived, so they are handed over now
 * (releaseOrphanedHeld, called once the app can start runs).
 */

// Builds the starter for a session's release (dispatch.ts sets it); firstText names the session
// when it has no title.
export type StarterProvider = (
  userId: number,
  sessionId: string,
  firstText: string,
) => Promise<Omit<NextStart, 'resume'>>;

let provider: StarterProvider | null = null;

export const setStarterProvider = (build: StarterProvider): void => {
  provider = build;
};

// Gives every restored hold of the user (or of the one session) that lacks it a starter; the
// failures, by session, for the caller to decide on.
const buildStarters = async (
  scope: { userId?: number; sessionId?: string } = {},
): Promise<Array<{ sessionId: string; error: unknown }>> => {
  const failures: Array<{ sessionId: string; error: unknown }> = [];
  const waiting = holdsWithoutStarter(scope.userId).filter(
    ({ sessionId }) => scope.sessionId === undefined || sessionId === scope.sessionId,
  );
  if (waiting.length === 0) return failures;
  if (provider === null) throw new Error('No starter provider is set for restored held messages');
  const build = provider;
  await Promise.all(
    waiting.map(async ({ sessionId, userId, firstText }) => {
      try {
        giveStarter(sessionId, await build(userId, sessionId, firstText));
      } catch (error) {
        failures.push({ sessionId, error });
      }
    }),
  );
  return failures;
};

/*
 * Before a release of one session (pause.ts): gives its restored hold its starter, nothing when it
 * has none to give. Throws what the build threw, before anything is released, so a session that
 * cannot run keeps its hold and its stored messages.
 */
export const ensureHeldStarter = async (sessionId: string): Promise<void> => {
  const [failed] = await buildStarters({ sessionId });
  if (failed !== undefined) throw failed.error;
};

/*
 * Before Resume all (pauseAll.ts): gives every restored hold of the user its starter. A session
 * that fails is left out of the release, its messages stored for the next start, and logged; the
 * rest are released. The ids of those left out.
 */
export const ensureHeldStarters = async (userId: number): Promise<Array<string>> => {
  const failed = await buildStarters({ userId });
  for (const { sessionId, error } of failed) {
    console.error(`Session ${sessionId} cannot start its held messages; they stay stored`, error);
    forgetRestoredHold(sessionId);
  }
  return failed.map(({ sessionId }) => sessionId);
};

// Sessions that have stored messages and nothing holds them (see the header).
const orphaned: Array<string> = [];

/*
 * Reads every stored message back into its session's hold (main.ts, after restorePauses and
 * restoreAllPauses); how many messages it restored. O(messages) time and memory.
 */
export const restoreHeld = async (): Promise<number> => {
  const stored = await loadStoredHeld();
  const retired = new Set(
    (
      await Session.findAll({
        where: { id: stored.map(({ sessionId }) => sessionId), retired: true },
        attributes: ['id'],
      })
    ).map(({ id }) => id),
  );
  await deleteStoredHeld([...retired]);
  let restored = 0;
  orphaned.length = 0;
  for (const { sessionId, userId, entries } of stored) {
    if (retired.has(sessionId)) continue;
    restoreHold(sessionId, userId, entries);
    restored += entries.length;
    if (!isHeld(holdFlagsOf(sessionId)) && !coveredByAllHold(sessionId, userId)) {
      orphaned.push(sessionId);
    }
  }
  return restored;
};

/*
 * Hands over what the orphaned sessions hold (see the header), once the app is up. A session that
 * cannot start its turn is logged and keeps its stored messages. Never throws.
 */
export const releaseOrphanedHeld = async (): Promise<void> => {
  const sessionIds = orphaned.splice(0);
  await Promise.all(
    sessionIds.map(async (sessionId) => {
      try {
        await ensureHeldStarter(sessionId);
        releaseDeliveries(sessionId, 'agent');
      } catch (error) {
        console.error(`Handing over the held messages of session ${sessionId} failed`, error);
        forgetRestoredHold(sessionId);
      }
    }),
  );
};
