import type { SDKMessage, SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import SessionRequest from '../../database/models/SessionRequest';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import { cacheMissNotice, judgeRequest } from './cacheMiss';
import type { Earlier, MissAlarm, PriorRequest } from './cacheMiss';

/*
 * One run's record of its API requests (sessionRequests, migration 33): a row per request of the
 * main conversation, with that request's own token counts and the cache-miss detector's verdict
 * (cacheMiss.ts). startTurn feeds it the stream it already reads for the context size; the usage
 * rows (usage.ts) are written as before, at the result, and this changes nothing about them.
 *
 * A request shows as a `message_start` raw stream event, whose usage holds its input and cache
 * counts, and ends with a `message_delta`, which carries the final counts; the row is written
 * then. A request cut off before its message_delta (an interrupt mid-stream) is written with what
 * its message_start said, when the next one starts or the run finishes. Subagent requests (stream
 * events with a parent tool call) are not recorded: their prompt is a different conversation, and
 * the CLI's own side calls (a title, a compaction summary) never reach the stream.
 *
 * The request's time is when its message_start arrived. The CLI version comes from the run's init
 * message, a compaction from a compact_boundary message.
 *
 * Writes go one after another, in the background, so reading the stream never waits on the
 * database, and nothing here can fail the run: a write or lookup that fails is logged with the
 * session id and dropped. A message_start with no model (the stream's type promises one, the wire
 * does not) is rejected where it enters, with RequestWithoutModelError, logged the same way and not
 * recorded: a row needs its model, and the lookups of the earlier request are keyed on it. finish() writes what is left and waits for the writes, then returns the
 * run's cacheMiss notice, if it owes one.
 */

type StreamEvent = SDKPartialAssistantMessage['event'];
type TurnNotice = Extract<SessionEventBody, { type: 'turnNotice' }>;

export interface RequestLog {
  // takes every message of the stream; reads the init and compact_boundary system messages
  note: (message: SDKMessage) => void;
  // takes a main-loop raw API stream event; ignores the ones that are not a request's start or end
  handle: (event: StreamEvent) => void;
  // writes the rest and returns the run's notice; never rejects, and repeat calls share one answer
  finish: () => Promise<TurnNotice | null>;
}

export interface RequestLogOptions {
  sessionId: string;
  runId: string;
  // the cacheMissTokens setting at the start of the run
  thresholdTokens: number;
}

interface Reading {
  requestIndex: number;
  at: Date;
  model: string;
  cliVersion: string | null;
  compacted: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreation5mTokens: number | null;
  cacheCreation1hTokens: number | null;
}

export class RequestWithoutModelError extends Error {
  constructor(sessionId: string, requestIndex: number) {
    super(
      `Session ${sessionId}: request ${requestIndex} started with no model in its message_start, so it is not recorded`,
    );
    this.name = 'RequestWithoutModelError';
  }
}

const priorOf = (row: SessionRequest | Reading): PriorRequest => ({
  at: 'createdAt' in row ? row.createdAt : row.at,
  cliVersion: row.cliVersion,
  cacheReadTokens: row.cacheReadTokens,
  cacheCreationTokens: row.cacheCreationTokens,
  cacheCreation5mTokens: row.cacheCreation5mTokens,
  cacheCreation1hTokens: row.cacheCreation1hTokens,
});

const PRIOR_COLUMNS = [
  'model',
  'createdAt',
  'cliVersion',
  'cacheReadTokens',
  'cacheCreationTokens',
  'cacheCreation5mTokens',
  'cacheCreation1hTokens',
];

export const createRequestLog = ({
  sessionId,
  runId,
  thresholdTokens,
}: RequestLogOptions): RequestLog => {
  let cliVersion: string | null = null;
  let compacted = false;
  let open: Reading | null = null;
  let count = 0;
  // what the run knows of the session's earlier requests: loaded from the database once, at the
  // first write, then kept up to date by the run's own writes
  let loaded = false;
  let latestModel: string | null = null;
  const lastByModel = new Map<string, PriorRequest | null>();
  const alarms: Array<MissAlarm> = [];
  let writes: Promise<void> = Promise.resolve();
  let finished: Promise<TurnNotice | null> | null = null;

  const earlierFor = async (model: string): Promise<Earlier> => {
    if (!loaded) {
      const latest = await SessionRequest.findOne({
        where: { sessionId },
        order: [['id', 'DESC']],
        attributes: ['model'],
      });
      latestModel = latest?.model ?? null;
      loaded = true;
    }
    if (!lastByModel.has(model)) {
      const row = await SessionRequest.findOne({
        where: { sessionId, model },
        order: [['id', 'DESC']],
        attributes: PRIOR_COLUMNS,
      });
      lastByModel.set(model, row === null ? null : priorOf(row));
    }
    return { latestModel, sameModel: lastByModel.get(model) ?? null };
  };

  const write = async (reading: Reading): Promise<void> => {
    const verdict = judgeRequest(reading, await earlierFor(reading.model), thresholdTokens);
    await SessionRequest.create({
      sessionId,
      runId,
      requestIndex: reading.requestIndex,
      model: reading.model,
      cliVersion: reading.cliVersion,
      inputTokens: reading.inputTokens,
      outputTokens: reading.outputTokens,
      cacheReadTokens: reading.cacheReadTokens,
      cacheCreationTokens: reading.cacheCreationTokens,
      cacheCreation5mTokens: reading.cacheCreation5mTokens,
      cacheCreation1hTokens: reading.cacheCreation1hTokens,
      ...verdict,
      createdAt: reading.at,
    });
    latestModel = reading.model;
    lastByModel.set(reading.model, priorOf(reading));
    if (verdict.missAlarm && verdict.missTokens !== null) {
      alarms.push({
        requestIndex: reading.requestIndex,
        model: reading.model,
        // the miss is what was cached minus what this request read
        cached: reading.cacheReadTokens + verdict.missTokens,
        read: reading.cacheReadTokens,
        missTokens: verdict.missTokens,
      });
    }
  };

  const flush = (): void => {
    if (open === null) return;
    const reading = open;
    open = null;
    writes = writes
      .then(async () => write(reading))
      .catch((e: unknown) => {
        console.error(`Session ${sessionId}: request ${reading.requestIndex} not recorded`, e);
      });
  };

  const note: RequestLog['note'] = (message) => {
    if (message.type !== 'system') return;
    if (message.subtype === 'init') cliVersion = message.claude_code_version;
    else if (message.subtype === 'compact_boundary') compacted = true;
  };

  const handle: RequestLog['handle'] = (event) => {
    if (event.type === 'message_start') {
      flush();
      // the SDK types model as a string; a stream that omits it is untrusted input, rejected here
      const model: unknown = event.message.model;
      if (typeof model !== 'string' || model === '') {
        console.error(new RequestWithoutModelError(sessionId, count));
        return;
      }
      const u = event.message.usage;
      open = {
        requestIndex: count,
        at: new Date(),
        model,
        cliVersion,
        compacted,
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheCreationTokens: u.cache_creation_input_tokens ?? 0,
        cacheCreation5mTokens: u.cache_creation?.ephemeral_5m_input_tokens ?? null,
        cacheCreation1hTokens: u.cache_creation?.ephemeral_1h_input_tokens ?? null,
      };
      count += 1;
      compacted = false;
    } else if (event.type === 'message_delta' && open !== null) {
      // the final counts; null means unchanged since message_start
      const u = event.usage;
      open.inputTokens = u.input_tokens ?? open.inputTokens;
      open.outputTokens = u.output_tokens;
      open.cacheReadTokens = u.cache_read_input_tokens ?? open.cacheReadTokens;
      open.cacheCreationTokens = u.cache_creation_input_tokens ?? open.cacheCreationTokens;
      flush();
    }
  };

  const finish: RequestLog['finish'] = async () => {
    if (finished !== null) return finished;
    flush();
    finished = writes.then(() => cacheMissNotice(sessionId, alarms));
    return finished;
  };

  return { note, handle, finish };
};
