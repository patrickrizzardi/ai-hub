import type { RowAnswer } from './answer';
import { dialerFor } from './dial';
import type { DriverCall } from './driver';
import { DEFAULT_LIMITS, STOP_TIMEOUT_MS } from './limits';
import type { QueryLimits } from './limits';
import { startMysql } from './mysql';
import { startPostgres } from './postgres';
import { startRedis } from './redis';
import type { ReplyAnswer } from './redis';
import type { DatabaseTarget } from './target';

export type QueryOutcome = { ok: true; text: string } | { ok: false; error: string };

const MAX_ERROR_CHARS = 600;

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const asText = (answer: RowAnswer | ReplyAnswer): string =>
  JSON.stringify('rows' in answer ? { ...answer, rowCount: answer.rows.length } : answer);

const messageOf = (target: DatabaseTarget, error: unknown): string => {
  const raw = error instanceof Error ? error.message : 'the call failed';
  const hidden = target.password === null ? raw : raw.replaceAll(target.password, '***');
  const text = hidden.replaceAll(/\s+/g, ' ').trim().slice(0, MAX_ERROR_CHARS);
  const through =
    target.bastionServerId === null
      ? ''
      : ' (through its bastion: if the connection closed at once, the bastion may refuse the forward or not reach the host)';
  return `${text.length === 0 ? 'the call failed' : text}${through}`;
};

const start = (
  target: DatabaseTarget,
  dialer: Parameters<typeof startPostgres>[1],
  request: string,
  limits: QueryLimits,
): DriverCall<RowAnswer | ReplyAnswer> => {
  if (target.kind === 'postgres') return startPostgres(target, dialer, request, limits);
  if (target.kind === 'mysql') return startMysql(target, dialer, request, limits);
  return startRedis(target, dialer, request, limits);
};

export const runDatabaseQuery = async (
  target: DatabaseTarget,
  request: string,
  limits: QueryLimits = DEFAULT_LIMITS,
): Promise<QueryOutcome> => {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), limits.deadlineMs);
  const timedOut = new Promise<'deadline'>((resolve) => {
    deadline.signal.addEventListener('abort', () => resolve('deadline'));
  });
  let call: DriverCall<RowAnswer | ReplyAnswer> | null = null;
  try {
    const dialled = await Promise.race([dialerFor(target, deadline.signal), timedOut]);
    if (dialled === 'deadline') {
      return {
        ok: false,
        error: `Stopped: the call ran past ${limits.deadlineMs / 1000} seconds before it connected`,
      };
    }
    if (!dialled.ok) return { ok: false, error: dialled.error };
    call = start(target, dialled.dialer, request, limits);
    const finished = await Promise.race([call.result.then((answer) => ({ answer })), timedOut]);
    if (finished === 'deadline') {
      await Promise.race([call.stop(), sleep(STOP_TIMEOUT_MS)]);
      return {
        ok: false,
        error: `Stopped: the query ran past ${limits.deadlineMs / 1000} seconds and was cancelled on the database. Narrow it (a WHERE, a LIMIT) and run it again`,
      };
    }
    return { ok: true, text: asText(finished.answer) };
  } catch (error) {
    await call?.stop().catch(() => undefined);
    return { ok: false, error: messageOf(target, error) };
  } finally {
    clearTimeout(timer);
  }
};
