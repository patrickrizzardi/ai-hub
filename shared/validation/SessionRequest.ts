import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { queryNumber } from './queryNumber';

/*
 * sessionRequests (migration 33): one row per API request of a session's main conversation, with
 * that request's own token counts as the API reported them and the cache-miss detector's verdict
 * (server/modules/claude/cacheMiss.ts).
 *
 * The detector counts a request's miss against the previous request of the same session on the
 * same model, because the prompt cache is kept per model:
 *  - missTokens    what that previous request had cached (its cache read plus cache write) minus
 *                  what this one read, never below 0; null when there is no such request
 *  - missExpected  why a miss is expected here, or null when nothing explains one:
 *                  firstRequest  the session's first request
 *                  modelChanged  the session's previous request ran on another model (the first
 *                                request on a model has nothing cached, and one switching back
 *                                may no longer find its old entries)
 *                  cacheExpired  longer since that previous request than its cache lives (1 hour,
 *                                or 5 minutes when it wrote only 5-minute entries)
 *                  cliChanged    the CLI version differs from that previous request's
 *                  compacted     the CLI compacted the conversation since the previous request
 *  - missAlarm     missTokens above the cacheMissTokens setting with no reason above; always false
 *                  while the setting is 0
 */

export const missExpectedReasons = [
  'firstRequest',
  'modelChanged',
  'cacheExpired',
  'cliChanged',
  'compacted',
] as const;

export type MissExpected = (typeof missExpectedReasons)[number];

const count = v.pipe(v.number(), v.integer(), v.minValue(0));

export const SessionRequestSchema = v.object({
  id: v.number(),
  sessionId: v.pipe(v.string(), v.uuid()),
  runId: v.pipe(v.string(), v.uuid()),
  requestIndex: count,
  model: v.string(),
  cliVersion: v.nullable(v.string()),
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheCreationTokens: count,
  cacheCreation5mTokens: v.nullable(count),
  cacheCreation1hTokens: v.nullable(count),
  missTokens: v.nullable(count),
  missExpected: v.nullable(v.picklist(missExpectedReasons)),
  missAlarm: v.boolean(),
  createdAt: v.date(),
});

export type SessionRequestAttributes = v.InferOutput<typeof SessionRequestSchema>;

export type SessionRequestCreationAttributes = Optional<
  SessionRequestAttributes,
  'id' | 'createdAt'
>;

/*
 * GET /api/v1/sessions/:id/requests?limit=<1..1000, default 200>&after=<id>: the session's
 * requests, oldest first. `after` is the id of the last request a client holds, so asking again
 * with the last id it got returns only newer ones, and an empty page means it has them all.
 */
export const SESSION_REQUESTS_DEFAULT_LIMIT = 200;
export const SESSION_REQUESTS_MAX_LIMIT = 1000;

export const SessionRequestsQuerySchema = v.object({
  limit: v.optional(queryNumber('limit', 1, SESSION_REQUESTS_MAX_LIMIT)),
  after: v.optional(queryNumber('after', 0, Number.MAX_SAFE_INTEGER)),
});

// One request as the route returns it: the row without its session id, the time as ISO text.
export const SessionRequestViewSchema = v.object({
  ...v.omit(SessionRequestSchema, ['sessionId', 'createdAt']).entries,
  createdAt: v.string(),
});

export const SessionRequestsSchema = v.object({
  requests: v.array(SessionRequestViewSchema),
});

export type SessionRequestView = v.InferOutput<typeof SessionRequestViewSchema>;
export type SessionRequests = v.InferOutput<typeof SessionRequestsSchema>;
