import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { modelCallPurpose } from '../../../shared/validation/ModelCall';
import type { modelCallOutcome } from '../../../shared/validation/ModelCall';
import type { OwnerReply } from '../../../shared/validation/Session';
import { recordModelCall } from '../modelCalls/modelCalls';
import type { PickUsage } from '../relevance/picker';
import { accountForTurn } from './account';
import { isListedSession } from './listedRow';
import { haikuOwnerReplyModel, OwnerReplyFailure } from './ownerReplyModel';
import type { OwnerReplyModel } from './ownerReplyModel';
import { hasUnclosedRun, onRunClosed, onRunOpening } from './runLog';
import type { ClosedRun } from './runLog';
import { publishSessionUpdated } from './sessions';

const TIMED_OUT = Symbol('timed out');

interface Outcome {
  outcome: (typeof modelCallOutcome)[number];
  verdict: OwnerReply;
  model: string;
  usage: PickUsage | null;
  latencyMs: number;
}

const askModel = async (
  ownerReplyModel: OwnerReplyModel,
  { userId, sessionId, lastReply }: ClosedRun,
): Promise<Outcome> => {
  const started = performance.now();
  const abort = new AbortController();
  const timedOut = Promise.withResolvers<typeof TIMED_OUT>();
  const timer = setTimeout(() => {
    timedOut.resolve(TIMED_OUT);
    abort.abort();
  }, ownerReplyModel.timeoutMs);
  const outcome = (
    kind: Outcome['outcome'],
    verdict: OwnerReply,
    rest: Partial<Pick<Outcome, 'model' | 'usage'>> = {},
  ): Outcome => ({
    outcome: kind,
    verdict,
    model: rest.model ?? ownerReplyModel.model,
    usage: rest.usage ?? null,
    latencyMs: Math.round(performance.now() - started),
  });
  try {
    const calling = ownerReplyModel.classify(
      lastReply,
      abort.signal,
      async () => (await accountForTurn(userId, sessionId)).token,
    );
    calling.catch(() => undefined);
    const answer = await Promise.race([calling, timedOut.promise]);
    if (answer === TIMED_OUT) return outcome('timeout', 'unknown');
    return outcome('ok', answer.verdict, {
      model: answer.model ?? ownerReplyModel.model,
      usage: answer.usage,
    });
  } catch (error) {
    if (abort.signal.aborted) return outcome('timeout', 'unknown');
    console.error(`Reading the last reply of session ${sessionId} failed; it reads unknown`, error);
    return outcome(
      'error',
      'unknown',
      error instanceof OwnerReplyFailure
        ? { model: error.model ?? ownerReplyModel.model, usage: error.usage }
        : {},
    );
  } finally {
    clearTimeout(timer);
  }
};

const record = async (
  { userId, sessionId }: ClosedRun,
  agentId: number | null,
  ownerReplyModel: OwnerReplyModel,
  result: Outcome,
): Promise<void> => {
  await recordModelCall({
    purpose: modelCallPurpose.OWNER_REPLY,
    userId,
    agentId,
    sessionId,
    model: result.model,
    outcome: result.outcome,
    timeoutMs: ownerReplyModel.timeoutMs,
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

const STORE_SQL = `
UPDATE "sessions" SET "ownerReply" = $1
WHERE "id" = $2 AND "userId" = $3
  AND NOT EXISTS (SELECT 1 FROM "runs" WHERE "runs"."sessionId" = $2 AND "runs"."startedAt" > $4)`;

const CLEAR_SQL = `UPDATE "sessions" SET "ownerReply" = NULL WHERE "id" = $1 AND "ownerReply" IS NOT NULL`;

interface ReadInFlight {
  answered: boolean;
}

const readsInFlight = new Map<string, ReadInFlight>();

export const clearOwnerReply = async (sessionId: string): Promise<boolean> => {
  const reading = readsInFlight.get(sessionId);
  if (reading !== undefined) reading.answered = true;
  const [, cleared] = await sequelize.query(CLEAR_SQL, {
    bind: [sessionId],
    type: QueryTypes.UPDATE,
  });
  return cleared > 0;
};

const isSuperseded = (sessionId: string, reading: ReadInFlight): boolean =>
  hasUnclosedRun(sessionId) || reading.answered;

const storeVerdict = async (
  { userId, sessionId, startedAt }: ClosedRun,
  verdict: OwnerReply,
  reading: ReadInFlight,
): Promise<boolean> => {
  if (isSuperseded(sessionId, reading)) return false;
  const [, stored] = await sequelize.query(STORE_SQL, {
    bind: [verdict, sessionId, userId, startedAt],
    type: QueryTypes.UPDATE,
  });
  if (stored > 0 && isSuperseded(sessionId, reading)) {
    await clearOwnerReply(sessionId);
    return false;
  }
  return stored > 0;
};

export const readOwnerReply = async (
  run: ClosedRun,
  ownerReplyModel: OwnerReplyModel = haikuOwnerReplyModel,
): Promise<void> => {
  const reading: ReadInFlight = { answered: false };
  readsInFlight.set(run.sessionId, reading);
  try {
    if (run.outcome !== 'finished' || run.lastReply.trim() === '') return;
    if (!(await isListedSession(run.userId, run.sessionId))) return;
    const result = await askModel(ownerReplyModel, run);
    try {
      await record(run, null, ownerReplyModel, result);
    } catch (error) {
      console.error(`Recording the reply check of session ${run.sessionId} failed`, error);
    }
    const stored = await storeVerdict(run, result.verdict, reading);
    if (stored && result.verdict !== 'done') publishSessionUpdated(run.userId, run.sessionId);
  } catch (error) {
    console.error(`Reading the last reply of session ${run.sessionId} failed`, error);
  } finally {
    if (readsInFlight.get(run.sessionId) === reading) readsInFlight.delete(run.sessionId);
  }
};

const readsRunning = new Set<Promise<void>>();

export const settleOwnerReplyReads = async (): Promise<void> => {
  while (readsRunning.size > 0) await Promise.allSettled([...readsRunning]);
};

export const watchOwnerReplies = (): void => {
  onRunClosed((run) => {
    const reading: Promise<void> = readOwnerReply(run)
      .catch(() => undefined)
      .finally(() => readsRunning.delete(reading));
    readsRunning.add(reading);
  });
  onRunOpening(async ({ sessionId }) => {
    await clearOwnerReply(sessionId);
  });
};
