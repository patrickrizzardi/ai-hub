import * as v from 'valibot';

export const API_EXCHANGES_VERSION = 1;
export const REDACTED = '[redacted]';

const exchangeOutcomes = ['pass', 'fail', 'error'] as const;

const RecordedBodySchema = v.object({
  text: v.string(),
  bytes: v.pipe(v.number(), v.integer(), v.minValue(0)),
  truncated: v.boolean(),
  binary: v.boolean(),
});
export type RecordedBody = v.InferOutput<typeof RecordedBodySchema>;

const HeaderListSchema = v.array(v.tuple([v.string(), v.string()]));

const ExchangeSchema = v.object({
  index: v.pipe(v.number(), v.integer(), v.minValue(0)),
  caption: v.string(),
  expectedStatus: v.pipe(v.number(), v.integer()),
  outcome: v.picklist(exchangeOutcomes),
  status: v.nullable(v.pipe(v.number(), v.integer())),
  error: v.nullable(v.string()),
  durationMs: v.pipe(v.number(), v.integer(), v.minValue(0)),
  request: v.object({
    method: v.string(),
    path: v.string(),
    headers: HeaderListSchema,
    body: v.nullable(RecordedBodySchema),
  }),
  response: v.nullable(
    v.object({
      status: v.pipe(v.number(), v.integer()),
      statusText: v.string(),
      headers: HeaderListSchema,
      body: RecordedBodySchema,
    }),
  ),
});
export type RecordedExchange = v.InferOutput<typeof ExchangeSchema>;

export const ApiExchangesSchema = v.object({
  version: v.literal(API_EXCHANGES_VERSION),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  recordedAt: v.string(),
  summary: v.object({
    total: v.pipe(v.number(), v.integer(), v.minValue(0)),
    passed: v.pipe(v.number(), v.integer(), v.minValue(0)),
    failed: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  exchanges: v.array(ExchangeSchema),
});
export type ApiExchanges = v.InferOutput<typeof ApiExchangesSchema>;

const WORD = { pass: 'PASS', fail: 'FAIL', error: 'ERROR' } as const;

export const scoreboardText = (data: ApiExchanges): string => {
  const { passed, total } = data.summary;
  const lines = data.exchanges.map((exchange) => {
    const got =
      exchange.status === null
        ? `no answer (${exchange.error ?? 'unknown'})`
        : `got ${exchange.status}`;
    return `${exchange.index + 1}. ${WORD[exchange.outcome]}  ${exchange.caption}: ${exchange.request.method} ${exchange.request.path}, expected ${exchange.expectedStatus}, ${got}`;
  });
  return [`API drive: ${passed} of ${total} passed.`, ...lines].join('\n');
};
