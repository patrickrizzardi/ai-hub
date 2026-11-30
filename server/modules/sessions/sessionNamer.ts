import Session from '../../database/models/Session';
import { modelCallPurpose } from '../../../shared/validation/ModelCall';
import type { modelCallOutcome } from '../../../shared/validation/ModelCall';
import { recordModelCall } from '../modelCalls/modelCalls';
import type { PickUsage } from '../relevance/picker';
import { hubSettings } from '../settings/hubSettings';
import { accountForTurn } from './account';
import { TITLE_LENGTH } from './newSession';
import { isListedSession } from './listedRow';
import { publishSessionUpdated } from './sessions';
import { haikuTitleModel, TitleFailure } from './sessionTitleModel';
import type { SessionTitleModel } from './sessionTitleModel';

/*
 * Names a new session the owner's session list shows as a row, once, in the background (the
 * autoNameSessions setting, shared/validation/HubSettings.ts): one the owner started with a message
 * of their own, or one an agent dispatched that is the top of its project (listedRow.ts, the rule
 * the list is drawn by). The session is created and started
 * with the title made from its first message (newSession.ts sessionTitle), and nothing waits for
 * this: it runs after the start, and a Haiku call (sessionTitleModel.ts) turns the first message, with
 * the owner's secrets scrubbed by the caller, into a short title (the prompt asks for 1 to 5
 * words; parseTitle never cuts to a count).
 *
 * The new title is written only while the session still has the title it started with (a
 * conditional update), so a name the owner gave it meanwhile wins. A call that fails, times out, or
 * answers with nothing usable leaves the title as it was and logs why. The write leaves updatedAt
 * alone, as a rename does (sessionEdit.ts), and the fresh row is pushed to the owner's open clients
 * (sessions.ts publishSessionUpdated). Every call writes one modelCalls row (purpose session-title),
 * a timeout or a failure included.
 *
 * Off (the default), nothing here makes a call or writes a row.
 */

// What a title may start or end with and not keep: quotes, emphasis marks and sentence punctuation.
const EDGE_MARKS = /^[\s"'`“”‘’*_#]+|[\s"'`“”‘’*_#.,;:!?…。]+$/gu;

const stripEdges = (text: string): string => text.replaceAll(EDGE_MARKS, '');

// Words a phrase cannot end on: a title that ends on one was cut, so it loses them. Only words that
// need something after them: not "in" or "on" ("Log in"), nor "that" or "her" ("Fix that"). English
// only; a cut title in another language keeps its end.
const DANGLING_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'nor',
  'to',
  'of',
  'at',
  'by',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'than',
  'then',
  'via',
  'vs',
  'versus',
  'plus',
  'which',
  'if',
  'when',
  'while',
  'my',
  'our',
  'your',
  'their',
  'its',
]);

const endsDangling = (words: Array<string>): boolean => {
  const last = words.at(-1);
  return last !== undefined && DANGLING_WORDS.has(last.replaceAll(EDGE_MARKS, '').toLowerCase());
};

/*
 * The title in a model's answer: its first non-empty line with quotes and trailing punctuation
 * stripped; null when nothing is left. The words are never cut to a count (the prompt steers the
 * count, sessionTitleModel.ts), because a complete six-word title beats a cut five-word one. Only
 * an answer longer than a title may be loses whole words from its end, and a title that ends on a
 * connective (and, to, of, with, ...) loses those too, since it is a phrase that was left open.
 * O(n) time and memory in the answer.
 */
export const parseTitle = (answer: string): string | null => {
  const firstLine = answer.split('\n').find((line) => line.trim() !== '') ?? '';
  const words = stripEdges(firstLine)
    .split(/\s+/)
    .filter((word) => word !== '');
  while (words.length > 0 && Array.from(words.join(' ')).length > TITLE_LENGTH) {
    words.pop();
  }
  while (endsDangling(words)) words.pop();
  const title = stripEdges(words.join(' '));
  return title === '' ? null : title;
};

export interface NamingInput {
  userId: number;
  agentId: number;
  sessionId: string;
  // the title the session was created with; the new one is written only while it still has it
  originalTitle: string;
  // the first message, with the owner's secrets already scrubbed
  text: string;
}

const TIMED_OUT = Symbol('timed out');

interface Outcome {
  outcome: (typeof modelCallOutcome)[number];
  title: string | null;
  model: string;
  usage: PickUsage | null;
  latencyMs: number;
}

// Runs the call under the titleModel's cap and never throws: a timeout or failure is an outcome.
const askTitleModel = async (
  titleModel: SessionTitleModel,
  { userId, sessionId, text }: NamingInput,
): Promise<Outcome> => {
  const started = performance.now();
  const abort = new AbortController();
  const timedOut = Promise.withResolvers<typeof TIMED_OUT>();
  const timer = setTimeout(() => {
    timedOut.resolve(TIMED_OUT);
    abort.abort();
  }, titleModel.timeoutMs);
  const outcome = (
    kind: Outcome['outcome'],
    rest: Partial<Pick<Outcome, 'title' | 'model' | 'usage'>> = {},
  ): Outcome => ({
    outcome: kind,
    title: rest.title ?? null,
    model: rest.model ?? titleModel.model,
    usage: rest.usage ?? null,
    latencyMs: Math.round(performance.now() - started),
  });
  try {
    const calling = titleModel.title(
      text,
      abort.signal,
      async () => (await accountForTurn(userId, sessionId)).token,
    );
    // a call that loses the race still settles later; its rejection is nobody's to handle
    calling.catch(() => undefined);
    const answer = await Promise.race([calling, timedOut.promise]);
    if (answer === TIMED_OUT) return outcome('timeout');
    const title = parseTitle(answer.text);
    if (title === null) {
      console.error(
        `The title for session ${sessionId} was empty; keeping its first-message title`,
      );
      return outcome('error', { model: answer.model ?? titleModel.model, usage: answer.usage });
    }
    return outcome('ok', { title, model: answer.model ?? titleModel.model, usage: answer.usage });
  } catch (error) {
    if (abort.signal.aborted) return outcome('timeout');
    console.error(`Naming session ${sessionId} failed; keeping its first-message title`, error);
    return outcome(
      'error',
      error instanceof TitleFailure
        ? { model: error.model ?? titleModel.model, usage: error.usage }
        : {},
    );
  } finally {
    clearTimeout(timer);
  }
};

const record = async (
  input: NamingInput,
  titleModel: SessionTitleModel,
  result: Outcome,
): Promise<void> => {
  await recordModelCall({
    purpose: modelCallPurpose.SESSION_TITLE,
    userId: input.userId,
    agentId: input.agentId,
    sessionId: input.sessionId,
    model: result.model,
    outcome: result.outcome,
    timeoutMs: titleModel.timeoutMs,
    latencyMs: result.latencyMs,
    inputTokens: result.usage?.inputTokens ?? null,
    cacheWriteTokens: result.usage?.cacheWriteTokens ?? null,
    cacheReadTokens: result.usage?.cacheReadTokens ?? null,
    outputTokens: result.usage?.outputTokens ?? null,
    estimatedUsd: result.usage?.estimatedUsd ?? null,
    ruleCount: 0,
    pickedRuleIds: [],
    injectedRuleIds: [],
    noteCount: 0,
    pickedNoteIds: [],
    injectedNoteIds: [],
  });
};

/*
 * Names the session when the setting is on; never throws, so a caller may fire and forget it. The
 * model is the titleModel, the real one by default. O(1) time and memory apart from the model call.
 */
export const nameSession = async (
  input: NamingInput,
  titleModel: SessionTitleModel = haikuTitleModel,
): Promise<void> => {
  try {
    if (!(await hubSettings()).autoNameSessions) return;
    if (!(await isListedSession(input.userId, input.sessionId))) return;
    const result = await askTitleModel(titleModel, input);
    try {
      await record(input, titleModel, result);
    } catch (error) {
      console.error(`Recording the title call of session ${input.sessionId} failed`, error);
    }
    if (result.title === null || result.title === input.originalTitle) return;
    const [renamed] = await Session.update(
      { title: result.title },
      {
        where: { id: input.sessionId, userId: input.userId, title: input.originalTitle },
        silent: true,
      },
    );
    if (renamed === 0) {
      console.info(`Session ${input.sessionId} was renamed meanwhile; its name is kept`);
      return;
    }
    publishSessionUpdated(input.userId, input.sessionId);
  } catch (error) {
    console.error(`Naming session ${input.sessionId} failed`, error);
  }
};

// Starts nameSession when the caller asks for it (`requested`), without waiting for it: the
// start never waits for the name.
export const nameInBackground = (requested: boolean | undefined, input: NamingInput): void => {
  if (requested === true) nameSession(input).catch(() => undefined);
};
