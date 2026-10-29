import Session from '../../database/models/Session';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { startTurn } from '../claude/execute';
import type { RunOptions } from '../claude/execute';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { resolveLaunchProject } from '../projects/launch';
import { resolveAccount } from './account';
import { buildRunOptions } from './runOptions';
import { ownedSession } from './sessions';
import { deliver, runningTurn } from './turns';
import type { StartTurn } from './turns';

/*
 * A user's message to an agent: one turn of one of the user's agents, inside one of that agent's
 * attached projects, its events streamed to whoever follows the session.
 *
 * A new session (no sessionId) names its agent and its project. The agent must be the user's and
 * the project attached to it (projects/launch.ts), and the user must have a Claude account. The
 * session row is written with its owner, account, agent and project before the turn starts, and
 * its id is minted here. Its title is the first message (sessionTitle), and every turn of the
 * session runs under that title.
 *
 * A continued session is looked up among the user's own; any other id, someone else's included,
 * answers the same notFound. It always runs the agent and project it was started with: nothing in
 * the message can point it elsewhere. The launch is checked again, so a project detached from the
 * agent since, or a deleted agent or project, refuses it. A message for a session whose turn is
 * still running goes into that turn (turns.ts).
 *
 * attach(sessionId) runs once every check has passed and before any event: it is how the caller
 * subscribes the connection to the session, and it returns where the events go. Turns keep running
 * when that connection goes away; their transcript and usage are stored either way.
 */

type Emit = (event: SessionEvent) => void;

export type Runner = typeof startTurn;

// Either a new session of this agent in this project, or a session the user already has.
export type DispatchTarget = { sessionId: string } | { agentId: number; projectId: number };

export type DispatchInput = DispatchTarget & {
  userId: number;
  text: string;
  attach: (sessionId: string) => Emit;
};

// What every turn of a session runs with: the same account, options and events.
interface TurnSetup {
  sessionId: string;
  accountId: number;
  options: RunOptions;
  emit: Emit;
}

const TITLE_LENGTH = 80;

// A session's title, made from the message that starts it: whitespace collapsed to single spaces,
// cut to TITLE_LENGTH characters (whole code points, so no character is split in half).
export const sessionTitle = (text: string): string =>
  Array.from(text.replaceAll(/\s+/g, ' ').trim()).slice(0, TITLE_LENGTH).join('').trimEnd();

const turnStarter =
  ({ sessionId, accountId, options, emit }: TurnSetup, runner: Runner): StartTurn =>
  (text, resume) =>
    runner(text, { accountId, id: sessionId, resume }, options, { emit });

const startSession = async (
  {
    userId,
    agentId,
    projectId,
    text,
    attach,
  }: DispatchInput & { agentId: number; projectId: number },
  runner: Runner,
): Promise<string> => {
  const agent = await findAgent(userId, agentId);
  const { cwd } = await resolveLaunchProject(userId, agent.id, projectId);
  const accountId = await resolveAccount(userId, projectId);
  const title = sessionTitle(text);
  const options = await buildRunOptions(agent, cwd, title);
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId, agentId: agent.id, projectId, title });
  const emit = attach(id);
  deliver(id, text, turnStarter({ sessionId: id, accountId, options, emit }, runner), false);
  return id;
};

const continueSession = async (
  { userId, sessionId, text, attach }: DispatchInput & { sessionId: string },
  runner: Runner,
): Promise<string> => {
  const session = await ownedSession(userId, sessionId);
  const { agentId, projectId } = session;
  if (agentId === null || projectId === null) {
    throw new LibraryError("This session's agent or project no longer exists", 'notFound');
  }
  const agent = await findAgent(userId, agentId);
  const { cwd } = await resolveLaunchProject(userId, agentId, projectId);
  // a session from before titles has none stored; it gets one made the same way, not saved
  const options = await buildRunOptions(agent, cwd, session.title ?? sessionTitle(text));
  const emit = attach(session.id);
  const start = turnStarter(
    {
      sessionId: session.id,
      accountId: session.accountId,
      options,
      emit,
    },
    runner,
  );
  deliver(session.id, text, start, true);
  return session.id;
};

// Runs the message and resolves with its session's id once the turn has started (or the message
// went into the running one). A refusal rejects with a LibraryError whose message is safe to show.
export const dispatch = async (
  input: DispatchInput,
  runner: Runner = startTurn,
): Promise<string> =>
  'sessionId' in input ? continueSession(input, runner) : startSession(input, runner);

// Stops the session's running turn, if it has one; the session must be the user's.
export const cancelTurn = async (userId: number, sessionId: string): Promise<void> => {
  const session = await ownedSession(userId, sessionId);
  runningTurn(session.id)?.cancel();
};
