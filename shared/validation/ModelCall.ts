import * as v from 'valibot';

/*
 * The model calls the hub makes on a user's behalf outside an agent's own turn (migration 21), by
 * purpose: the relevance picker, and the Haiku call that titles a session the owner starts
 * (autoNameSessions, modules/sessions/sessionNamer.ts). A session-title row records no rules or notes.
 */
export const modelCallPurpose = { RELEVANCE: 'relevance', SESSION_TITLE: 'session-title' } as const;

export const modelCallOutcome = ['ok', 'timeout', 'error'] as const;

// GET /api/v1/model-calls/summary?purpose=relevance&since=<ISO date or timestamp>. Without since,
// every call the user has.
export const ModelCallSummaryQuerySchema = v.object({
  purpose: v.picklist(Object.values(modelCallPurpose)),
  since: v.optional(
    v.pipe(
      v.string(),
      v.transform((text) => new Date(text)),
      v.check((date) => !Number.isNaN(date.getTime()), 'Must be an ISO date'),
    ),
  ),
});

export const ModelCallSummarySchema = v.object({
  purpose: v.picklist(Object.values(modelCallPurpose)),
  // the start of the period summed, as an ISO timestamp; null for every call
  since: v.nullable(v.string()),
  calls: v.number(),
  outcomes: v.object({ ok: v.number(), timeout: v.number(), error: v.number() }),
  // timeouts over calls; null with no calls
  timeoutRate: v.nullable(v.number()),
  // what the API reported, summed over the calls that reported usage
  tokens: v.object({
    input: v.number(),
    cacheWrite: v.number(),
    cacheRead: v.number(),
    output: v.number(),
  }),
  // The SDK's estimate from a price table bundled with it, summed: not a bill. Tokens are the
  // hard numbers. Null when no call reported one.
  estimatedUsd: v.nullable(v.number()),
  // over every call, timeouts included (which wait the cap); null with no calls
  latencyMs: v.object({ average: v.nullable(v.number()), p95: v.nullable(v.number()) }),
  // over the calls that answered (outcome ok): the rules picked per call, and the share that
  // picked none; null with no such call
  picksPerCall: v.nullable(v.number()),
  emptyPickRate: v.nullable(v.number()),
  // every timeout cap in force over the period, ascending
  timeoutCapsMs: v.array(v.number()),
});

export type ModelCallSummaryQuery = v.InferOutput<typeof ModelCallSummaryQuerySchema>;
export type ModelCallSummary = v.InferOutput<typeof ModelCallSummarySchema>;
