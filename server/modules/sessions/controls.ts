import * as v from 'valibot';
import { ControlRequestSchema } from '../../../shared/validation/AgentControls';
import type { ControlResult, ControlVerb } from '../../../shared/validation/AgentControls';
import type Session from '../../database/models/Session';
import { interruptAndHold, pauseAtToolBoundary } from './holdInterrupt';
import { killAtToolBoundary, killForOwner } from './kill';
import { pauseSession, resumeSession } from './pause';
import { ownedSession } from './sessions';
import { hasToolCall } from './toolCalls';
import { pausedAll } from './allHold';
import { isPaused, runningTurn, unreadCount } from './turns';

/*
 * The owner's per-session Pause, Stop, Kill and Resume (POST /api/v1/agent-controls/:sessionId/<verb>,
 * shared/validation/AgentControls.ts says what each does). Each acts on that one session and no other:
 * the sessions it dispatched keep running and their reports wait for it behind its hold (a hold keeps
 * every message and hub message for the session, holdRules.ts). A retired session holds nothing, so a
 * verb on it does nothing. What acts on a whole tree is the "all" verbs (pauseAll.ts) and the agents'
 * own pause_agent, stop_agent and kill_agent (pauseBelow). The holds it places are the owner's
 * (holdRules.ts), so a lead's message or resume_agent never starts what it holds; only the owner's
 * Resume releases them, and it releases the agent's hold too. The answer lists the session and what
 * the verb did to it.
 *
 * Pause and Stop hold the session first, so nothing new starts in it, and then end its running step:
 * Pause at the running tool call's end (holdInterrupt.ts pauseAtToolBoundary), Stop now
 * (interruptAndHold). `letFinish` may name the session itself: Stop pauses it instead, and Kill spares
 * it until its running tool call ends. A session with no tool call open is treated now. A name other
 * than the session is a 400, so a dialog that lists a session the verb does not act on does not
 * silently act on something else.
 */

const targetSet = (root: Session): Array<string> => (root.retired ? [] : [root.id]);

// The body of Stop and Kill, with `letFinish` held to the session itself.
const letFinishOf = (input: unknown, targets: ReadonlyArray<string>): Set<string> => {
  const inSet = new Set(targets);
  const body = v.parse(
    v.pipe(
      ControlRequestSchema,
      v.check(
        ({ letFinish = [] }) => letFinish.every((id) => inSet.has(id)),
        'letFinish may only name the session itself',
      ),
    ),
    input ?? {},
  );
  return new Set(body.letFinish ?? []);
};

type Outcome = ControlResult['sessions'][number]['outcome'];

const pauseBranch = async (
  userId: number,
  targets: Array<string>,
): Promise<Array<{ sessionId: string; outcome: Outcome }>> => {
  const held: Array<{ sessionId: string; already: boolean }> = [];
  for (const sessionId of targets) {
    held.push({ sessionId, ...(await pauseSession(userId, sessionId, { by: 'owner' })) });
  }
  return held.map(({ sessionId, already }) => {
    if (runningTurn(sessionId) === undefined) {
      return { sessionId, outcome: already ? 'unchanged' : 'applied' };
    }
    pauseAtToolBoundary(sessionId, userId, 'owner');
    return { sessionId, outcome: 'deferred' };
  });
};

const stopBranch = async (
  userId: number,
  targets: Array<string>,
  letFinish: ReadonlySet<string>,
): Promise<Array<{ sessionId: string; outcome: Outcome }>> => {
  const held: Array<{ sessionId: string; already: boolean }> = [];
  for (const sessionId of targets) {
    held.push({
      sessionId,
      ...(await pauseSession(userId, sessionId, { by: 'owner' }, { stopped: true })),
    });
  }
  return Promise.all(
    held.map(async ({ sessionId, already }): Promise<{ sessionId: string; outcome: Outcome }> => {
      if (
        letFinish.has(sessionId) &&
        runningTurn(sessionId) !== undefined &&
        hasToolCall(sessionId)
      ) {
        pauseAtToolBoundary(sessionId, userId, 'owner');
        return { sessionId, outcome: 'deferred' };
      }
      const interrupted = await interruptAndHold(sessionId, 'stop', 'owner');
      if (interrupted) return { sessionId, outcome: 'applied' };
      return { sessionId, outcome: already ? 'unchanged' : 'applied' };
    }),
  );
};

const killBranch = async (
  userId: number,
  targets: Array<string>,
  letFinish: ReadonlySet<string>,
): Promise<Array<{ sessionId: string; outcome: Outcome }>> => {
  const later = targets.filter(
    (sessionId) =>
      letFinish.has(sessionId) && runningTurn(sessionId) !== undefined && hasToolCall(sessionId),
  );
  const now = targets.filter((sessionId) => !later.includes(sessionId));
  // what Kill will change, read before it does
  const changes = new Set(
    now.filter(
      (sessionId) =>
        runningTurn(sessionId) !== undefined ||
        isPaused(sessionId) ||
        pausedAll(userId) ||
        unreadCount(sessionId) > 0,
    ),
  );
  await killForOwner(userId, now);
  for (const sessionId of later) killAtToolBoundary(userId, sessionId);
  return targets.map((sessionId) => {
    if (later.includes(sessionId)) return { sessionId, outcome: 'deferred' };
    return { sessionId, outcome: changes.has(sessionId) ? 'applied' : 'unchanged' };
  });
};

const resumeBranch = async (
  userId: number,
  targets: Array<string>,
): Promise<Array<{ sessionId: string; outcome: Outcome }>> => {
  const outcomes: Array<{ sessionId: string; outcome: Outcome }> = [];
  for (const sessionId of targets) {
    const resumed = await resumeSession(userId, sessionId, 'owner');
    let outcome: Outcome = 'applied';
    if (!resumed.wasPaused) outcome = 'unchanged';
    // only the owner-wide hold can still stand after the owner's own release
    else if (resumed.stillHeldByOwner) outcome = 'held';
    outcomes.push({ sessionId, outcome });
  }
  return outcomes;
};

/*
 * Runs a verb on the session alone. `input` is the request body (ignored by pause and resume). Throws
 * LibraryError notFound for a session that is not the user's, ValiError for a body that fails
 * ControlRequestSchema or names another session. One query and constant time.
 */
export const controlAgent = async (
  userId: number,
  sessionId: string,
  verb: ControlVerb | 'resume',
  input: unknown,
): Promise<ControlResult> => {
  const root = await ownedSession(userId, sessionId);
  const targets = targetSet(root);
  const letFinish =
    verb === 'stop' || verb === 'kill' ? letFinishOf(input, targets) : new Set<string>();
  switch (verb) {
    case 'pause':
      return { verb, sessions: await pauseBranch(userId, targets) };
    case 'stop':
      return { verb, sessions: await stopBranch(userId, targets, letFinish) };
    case 'kill':
      return { verb, sessions: await killBranch(userId, targets, letFinish) };
    case 'resume':
      return { verb, sessions: await resumeBranch(userId, targets) };
    default: {
      const unhandled: never = verb;
      throw new TypeError(`Unhandled control ${String(unhandled)}`);
    }
  }
};
