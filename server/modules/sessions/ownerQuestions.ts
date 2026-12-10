import { QueryTypes, UniqueConstraintError } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import TaskVerification from '../../database/models/TaskVerification';
import { QuestionAnswerBodySchema } from '../../../shared/validation/SessionQuestion';
import type {
  QuestionAnswer,
  QuestionKind,
  QuestionState,
  SessionQuestionView,
} from '../../../shared/validation/SessionQuestion';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { OwnerAskOutcome, OwnerQuestionInput } from '../claude/tools/ownerQuestionOps';
import type { HubToolLimits } from '../claude/tools/settings';
import { findAgent } from '../library/agents';
import { publishRowUpdated } from '../library/rowUpdated';
import { stillGranted } from './hubGrant';
import { timeOrAbort } from './timeOrAbort';
import { fileOwnerCard } from './ownerCards';
import { answerText, checkAnswer, checkQuestion, questionCard } from './ownerQuestionRules';
import { QuestionError } from './questionError';
import { markSessionWaiting, ownedSession } from './sessions';

/*
 * The questions an agent asks the owner in its own session (ask_user_question,
 * claude/tools/askUserQuestion.ts; the contract is shared/validation/SessionQuestion.ts), stored in
 * sessionQuestions (migration 95) so a page reloaded while the agent waits still shows the question.
 *
 * The agent's call opens the question and blocks on it the way ask_agent blocks (hubOps.ts
 * timeOrAbort, the run's wait cap), with its session marked waiting for the owner (runState.ts)
 * while it does. It ends one of three ways: the owner answers (answerQuestion, the REST route),
 * the cap runs out (expired), or the call's signal fires because the run ended (ended).
 *
 * Exactly one of them wins, and the database decides which: the answer and the close are each an
 * UPDATE of the row while it is still open, so an answer that lands as the wait runs out is either
 * taken (the close then finds the row answered and the agent gets the answer) or refused as no
 * longer open (409), never both. The agent's call returns once, so an answer reaches it at most
 * once, from whichever tab sends it first.
 *
 * What wakes the waiting call is process memory (`waiters`), the same as every hub tool wait, and
 * the hub runs one process: an open row always has its waiter in this process, because a restart
 * closes every open row as ended before the hub answers anything (endOpenQuestions, main.ts).
 *
 * An unanswered question never dies with the wait: when it closes as expired or ended, the hub files
 * the owner a card carrying it (ownerCards.ts fileOwnerCard, questionCard), blocked on the owner, so
 * it waits in the Inbox, and the owner's answer there wakes the asking session as any answer to a
 * card it blocked does. The call's outcome carries the card's id (cardId; null when filing failed,
 * which the agent is told). A question the planning module asks (planChat.ts) already has its card
 * and files none. A restart, which closes every open question as ended (endOpenQuestions), files
 * the card only for a session with no card waiting on the owner already, since a planning question
 * lost that way has its card.
 *
 * Every change of a row is pushed to the owner's clients as a rowUpdated of kind question.
 */

const TOOL = 'mcp__hub__ask_user_question';

interface Row {
  id: string;
  sessionId: string;
  userId: number;
  agentName: string;
  kind: QuestionKind;
  text: string;
  options: Array<string>;
  state: QuestionState;
  answer: QuestionAnswer | null;
  createdAt: Date;
  closedAt: Date | null;
}

const COLUMNS = `"id", "sessionId", "userId", "agentName", "kind", "text", "options", "state",
  "answer", "createdAt", "closedAt"`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const rowsOf = async (sql: string, bind: Array<unknown>): Promise<Array<Row>> =>
  sequelize.query<Row>(sql, { bind, type: QueryTypes.SELECT });

const toView = (row: Row): SessionQuestionView => ({
  id: row.id,
  sessionId: row.sessionId,
  agentName: row.agentName,
  kind: row.kind,
  text: row.text,
  options: row.options,
  state: row.state,
  answer: row.answer,
  createdAt: row.createdAt.toISOString(),
  closedAt: row.closedAt?.toISOString() ?? null,
});

const publish = (row: Row): void => {
  publishRowUpdated(row.userId, { type: 'rowUpdated', kind: 'question', row: toView(row) });
};

// The calls waiting on an open question, by its id: calling one wakes that call.
const waiters = new Map<string, () => void>();

const noQuestion = (): QuestionError => new QuestionError('No such question', 'notFound');

const closedWords: Record<Exclude<QuestionState, 'open'>, string> = {
  answered: 'This question was already answered.',
  expired:
    'The agent stopped waiting for an answer: its time limit ran out. Its question waits as a card in your Inbox.',
  ended:
    'The agent stopped waiting for an answer: its run ended. Its question waits as a card in your Inbox.',
};

const notOpen = (row: Row): QuestionError =>
  new QuestionError(
    row.state === 'open' ? 'This question is still open.' : closedWords[row.state],
    'conflict',
    toView(row),
  );

const readRow = async (userId: number, id: string): Promise<Row | null> => {
  const [row] = await rowsOf(
    `SELECT ${COLUMNS} FROM "sessionQuestions" WHERE "id" = $1 AND "userId" = $2`,
    [id, userId],
  );
  return row ?? null;
};

// The question closed as expired or ended, when it is still open; null when it is not.
const closeIfOpen = async (
  userId: number,
  id: string,
  state: 'expired' | 'ended',
): Promise<Row | null> => {
  const [row] = await rowsOf(
    `UPDATE "sessionQuestions" SET "state" = $3, "closedAt" = now()
       WHERE "id" = $1 AND "userId" = $2 AND "state" = 'open'
     RETURNING ${COLUMNS}`,
    [id, userId, state],
  );
  if (row !== undefined) publish(row);
  return row ?? null;
};

/*
 * Only an agent the owner talks to directly may ask: a session the owner started, never one an
 * agent dispatched or consulted, one handed over to another agent, or a verifier the hub launched.
 * The owner reads those through the agent above them, which ask_agent reaches.
 */
export const talksToOwnerDirectly = async ({ userId, sessionId }: HubCaller): Promise<boolean> => {
  const session = await ownedSession(userId, sessionId);
  const verifier = await TaskVerification.count({ where: { sessionId } });
  return session.parentSessionId === null && verifier === 0;
};

const mayAskOwner = async (caller: HubCaller): Promise<void> => {
  if (!(await talksToOwnerDirectly(caller))) {
    throw new HubToolError(
      'only an agent the owner talks to directly can ask the owner, and another agent started or holds your session. ask_agent reaches the agent that dispatched you.',
    );
  }
};

// Opens the caller's question; refused while the session already has one open.
const openQuestion = async (
  { userId, sessionId }: HubCaller,
  agentName: string,
  question: { kind: QuestionKind; text: string; options: Array<string> },
): Promise<Row> => {
  try {
    const [row] = await rowsOf(
      `INSERT INTO "sessionQuestions"
         ("id", "sessionId", "userId", "agentName", "kind", "text", "options")
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING ${COLUMNS}`,
      [
        crypto.randomUUID(),
        sessionId,
        userId,
        agentName,
        question.kind,
        question.text,
        JSON.stringify(question.options),
      ],
    );
    if (row === undefined) throw new Error('The question was not stored');
    publish(row);
    return row;
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw new HubToolError(
        'you already have a question open for the owner; ask one at a time and wait for its answer first.',
      );
    }
    throw error;
  }
};

// Files the owner's card for a question nobody can answer in the chat any more; null, logged, when
// filing failed, so the outcome tells the agent no card exists.
const fileQuestionCard = async (
  caller: HubCaller & { agentId: number },
  question: Row,
  onlyIfNoneOpen: boolean,
): Promise<number | null> => {
  try {
    return await fileOwnerCard(caller, questionCard(question, question.agentName), {
      onlyIfNoneOpen,
    });
  } catch (error) {
    console.error(`Filing the card for unanswered question ${question.id} failed`, error);
    return null;
  }
};

// Blocks until the question is answered, the cap runs out or the run ends, then settles the row.
const waitForAnswer = async (
  caller: HubCaller & { agentId: number },
  question: Row,
  {
    waitMs,
    signal,
    filesCard,
  }: { waitMs: number; signal: AbortSignal | undefined; filesCard: boolean },
): Promise<OwnerAskOutcome> => {
  const started = Date.now();
  const wake = new AbortController();
  waiters.set(question.id, () => {
    wake.abort();
  });
  try {
    // the caller's run is blocked here, which its session view shows as waiting on the owner
    const resume = markSessionWaiting(caller.userId, caller.sessionId, 'owner');
    try {
      await timeOrAbort(waitMs, wake.signal, signal);
    } finally {
      resume();
    }
  } finally {
    waiters.delete(question.id);
  }
  const closedAs = signal?.aborted === true ? 'ended' : 'expired';
  if ((await closeIfOpen(caller.userId, question.id, closedAs)) !== null) {
    const cardId = filesCard ? await fileQuestionCard(caller, question, false) : null;
    return { questionId: question.id, state: closedAs, waitedMs: Date.now() - started, cardId };
  }
  // the owner's answer took the row first
  const answered = await readRow(caller.userId, question.id);
  if (answered?.state !== 'answered' || answered.answer === null) {
    return {
      questionId: question.id,
      state: 'ended',
      waitedMs: Date.now() - started,
      cardId: null,
    };
  }
  return {
    questionId: question.id,
    state: 'answered',
    text: answerText(answered, answered.answer),
    answer: answered.answer,
  };
};

/*
 * Asks the caller's owner in the caller's own session and waits: the whole of ask_user_question
 * except the check that the agent still holds the tool, so the hub can ask in the chat for a tool of
 * its own (planning's chat-first asks, sessions/planChat.ts). Refused (HubToolError) in a session the
 * owner does not talk to directly, or for a question that does not fit. `opened` is told the
 * question's id as soon as it is stored, before the wait. `filesCard` (default true) is whether an
 * unanswered question becomes a card.
 */
export const askInSession = async (
  caller: HubCaller & { agentId: number },
  { waitMs }: HubToolLimits,
  input: OwnerQuestionInput,
  {
    signal,
    opened,
    filesCard = true,
  }: {
    signal: AbortSignal | undefined;
    opened?: (questionId: string) => void;
    // false for a question whose card already exists (planChat.ts)
    filesCard?: boolean;
  },
): Promise<OwnerAskOutcome> => {
  await mayAskOwner(caller);
  const checked = checkQuestion(input);
  if (!checked.ok) throw new HubToolError(checked.reason);
  const agent = await findAgent(caller.userId, caller.agentId);
  const question = await openQuestion(caller, agent.name, checked.value);
  try {
    opened?.(question.id);
    return await waitForAnswer(caller, question, { waitMs, signal, filesCard });
  } catch (error) {
    // a question nobody waits for any more never stays open
    await closeIfOpen(caller.userId, question.id, 'ended').catch((closing: unknown) => {
      console.error(`Closing question ${question.id} failed`, closing);
    });
    throw error;
  }
};

export const ownerQuestionOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'askOwner'> => ({
  askOwner: async (input, signal) => {
    await stillGranted(caller, TOOL);
    return askInSession(caller, limits, input, { signal });
  },
});

/*
 * The owner's answer to an open question of theirs: stored, handed to the waiting call, pushed, and
 * answered with the question as it now stands. A question that is not the caller's is notFound;
 * one no longer open is a conflict carrying it as it stands; an answer that does not fit it is
 * invalid (ownerQuestionRules.ts checkAnswer).
 */
export const answerQuestion = async (
  userId: number,
  questionId: string,
  body: unknown,
): Promise<SessionQuestionView> => {
  if (!UUID.test(questionId)) throw noQuestion();
  const id = questionId.toLowerCase();
  const given = v.parse(QuestionAnswerBodySchema, body);
  const row = await readRow(userId, id);
  if (row === null) throw noQuestion();
  if (row.state !== 'open') throw notOpen(row);
  const checked = checkAnswer(row, given);
  if (!checked.ok) throw new QuestionError(checked.reason, 'invalid');
  const [answered] = await rowsOf(
    `UPDATE "sessionQuestions" SET "state" = 'answered', "answer" = $3::jsonb, "closedAt" = now()
       WHERE "id" = $1 AND "userId" = $2 AND "state" = 'open'
     RETURNING ${COLUMNS}`,
    [id, userId, JSON.stringify(checked.value)],
  );
  if (answered === undefined) {
    const now = await readRow(userId, id);
    throw now === null ? noQuestion() : notOpen(now);
  }
  waiters.get(id)?.();
  publish(answered);
  return toView(answered);
};

// Every question of one of the user's sessions, oldest first; another user's session is notFound.
export const listQuestions = async (
  userId: number,
  sessionId: string,
): Promise<Array<SessionQuestionView>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await rowsOf(
    `SELECT ${COLUMNS} FROM "sessionQuestions" WHERE "sessionId" = $1 AND "userId" = $2
       ORDER BY "createdAt", "id"`,
    [session.id, userId],
  );
  return rows.map(toView);
};

// At start, before the hub answers anything: the calls that waited on open questions died with the
// last process, so each is closed as ended, and its session, when it has no card waiting on the
// owner, is filed one for it; answers the number closed.
export const endOpenQuestions = async (): Promise<number> => {
  const rows = await rowsOf(
    `UPDATE "sessionQuestions" SET "state" = 'ended', "closedAt" = now() WHERE "state" = 'open'
     RETURNING ${COLUMNS}`,
    [],
  );
  for (const row of rows) {
    const session = await Session.findOne({
      attributes: ['agentId'],
      where: { id: row.sessionId, userId: row.userId },
    });
    if (session?.agentId === null || session === null) continue;
    await fileQuestionCard(
      { userId: row.userId, sessionId: row.sessionId, agentId: session.agentId },
      row,
      true,
    );
  }
  return rows.length;
};
