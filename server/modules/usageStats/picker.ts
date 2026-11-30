import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { triggerBy } from '../../../shared/validation/Rule';
import type {
  PickerAgent,
  PickerAgentRule,
  PickerBucket,
  PickerCap,
  PickerCapChange,
  PickerPanel,
  PickerTokens,
  UsagePicker,
} from '../../../shared/validation/UsagePicker';
import type { Bounds, Span } from './range';
import { rangeOf } from './range';
import { ruleEffects } from './ruleEffect';
import type { RuleEffects } from './ruleEffect';
import { count, spreadColumns, spreadOf } from './sql';
import type { SpreadColumns } from './sql';
import { bucketsOf } from './trends';
import type { BucketSql } from './trends';

/*
 * The Usage page's Rules and picker tab (shared/validation/UsagePicker.ts): the picker's calls
 * (modelCalls) over the range and the range before, by cap, by bucket and by agent, and the rules'
 * effectiveness (ruleEffect.ts). Every statement is one GROUP BY over the user's calls in the
 * range, served by the (userId, createdAt) index, and none runs per row.
 *
 * Every statement binds $1 the user, $2 the purpose, $3 the span's start (null for no start) and
 * $4 its end, and reads modelCalls as `m`; a statement's own binds start at $5.
 */

const CALLS = `m."userId" = $1 AND m."purpose" = $2::text
   AND ($3::timestamptz IS NULL OR m."createdAt" >= $3::timestamptz)
   AND m."createdAt" < $4::timestamptz`;

const ANSWERED = `m."outcome" = 'ok'`;

// A call's tokens, a kind that was not reported counting as 0.
const kind = (column: string): string => `coalesce(m."${column}", 0)`;
const CALL_TOKENS = `(${kind('inputTokens')} + ${kind('cacheWriteTokens')}
                      + ${kind('cacheReadTokens')} + ${kind('outputTokens')})`;

/*
 * The figures of a group of calls, as columns: outcomes, latency's spread (every call), tokens by
 * kind over every call and over the answered ones, estimated dollars, and what the answered calls
 * were offered and picked. `picked` is a plain sum, so a call offered no rule adds 0 to both.
 */
const FIGURES = `count(*) AS "calls",
   count(*) FILTER (WHERE ${ANSWERED}) AS "answered",
   count(*) FILTER (WHERE m."outcome" = 'timeout') AS "timedOut",
   count(*) FILTER (WHERE m."outcome" = 'error') AS "errored",
   ${spreadColumns('m."latencyMs"', 'lat')},
   sum(${kind('inputTokens')}) AS "input", sum(${kind('cacheWriteTokens')}) AS "cacheWrite",
   sum(${kind('cacheReadTokens')}) AS "cacheRead", sum(${kind('outputTokens')}) AS "output",
   sum(${kind('inputTokens')}) FILTER (WHERE ${ANSWERED}) AS "okInput",
   sum(${kind('cacheWriteTokens')}) FILTER (WHERE ${ANSWERED}) AS "okCacheWrite",
   sum(${kind('cacheReadTokens')}) FILTER (WHERE ${ANSWERED}) AS "okCacheRead",
   sum(${kind('outputTokens')}) FILTER (WHERE ${ANSWERED}) AS "okOutput",
   sum(m."estimatedUsd") AS "usd",
   sum(cardinality(m."pickedRuleIds")) FILTER (WHERE ${ANSWERED}) AS "picked",
   sum(m."ruleCount") FILTER (WHERE ${ANSWERED}) AS "offered",
   count(*) FILTER (WHERE ${ANSWERED} AND cardinality(m."pickedRuleIds") = 0) AS "pickedNone"`;

type Num = string | number | null;

interface FiguresSql extends SpreadColumns<'lat'> {
  calls: Num;
  answered: Num;
  timedOut: Num;
  errored: Num;
  input: Num;
  cacheWrite: Num;
  cacheRead: Num;
  output: Num;
  okInput: Num;
  okCacheWrite: Num;
  okCacheRead: Num;
  okOutput: Num;
  usd: Num;
  picked: Num;
  offered: Num;
  pickedNone: Num;
}

const callBinds = (userId: number, purpose: string, span: Span | Bounds): Array<unknown> => [
  userId,
  purpose,
  span.from === null ? null : span.from.toISOString(),
  span.to.toISOString(),
];

const tokensOf = (input: Num, cacheWrite: Num, cacheRead: Num, output: Num): PickerTokens => {
  const [i = 0, w = 0, r = 0, o = 0] = [input, cacheWrite, cacheRead, output].map(count);
  return { input: i, cacheWrite: w, cacheRead: r, output: o, total: i + w + r + o };
};

const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

const numberOrNull = (value: Num): number | null => (value === null ? null : Number(value));

interface Totals {
  calls: number;
  answered: number;
  timedOut: number;
  errored: number;
  timeoutRate: number | null;
  answeredShare: number | null;
  latencyAvg: number | null;
  latencyP95: number | null;
  tokens: PickerTokens;
  // the answered calls' tokens, summed
  answeredTokens: PickerTokens;
  usd: number | null;
  picked: number;
  offered: number;
  picksPerCall: number | null;
  pickedNone: number | null;
}

// The figures of the user's calls over a span; a span with no call reads as zeros and nulls.
const totalsOver = async (
  userId: number,
  purpose: string,
  span: Span | Bounds,
): Promise<Totals> => {
  const [row] = await sequelize.query<FiguresSql>(
    `SELECT ${FIGURES} FROM "modelCalls" m WHERE ${CALLS}`,
    { bind: callBinds(userId, purpose, span), type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('An aggregate query returned no row');
  const calls = count(row.calls);
  const answered = count(row.answered);
  const timedOut = count(row.timedOut);
  const picked = count(row.picked);
  const offered = count(row.offered);
  return {
    calls,
    answered,
    timedOut,
    errored: count(row.errored),
    timeoutRate: ratio(timedOut, calls),
    answeredShare: ratio(answered, calls),
    latencyAvg: numberOrNull(row.latAvg),
    latencyP95: numberOrNull(row.latP95),
    tokens: tokensOf(row.input, row.cacheWrite, row.cacheRead, row.output),
    answeredTokens: tokensOf(row.okInput, row.okCacheWrite, row.okCacheRead, row.okOutput),
    usd: numberOrNull(row.usd),
    picked,
    offered,
    picksPerCall: ratio(picked, answered),
    pickedNone: ratio(count(row.pickedNone), answered),
  };
};

interface CapSql {
  timeoutMs: number;
  calls: string;
  timedOut: string;
}

// The caps in force: one entry per distinct timeoutMs among the range's calls, shortest first.
const capsOver = async (
  userId: number,
  purpose: string,
  span: Bounds,
): Promise<Array<PickerCap>> => {
  const rows = await sequelize.query<CapSql>(
    `SELECT m."timeoutMs", count(*) AS "calls",
            count(*) FILTER (WHERE m."outcome" = 'timeout') AS "timedOut"
       FROM "modelCalls" m WHERE ${CALLS}
      GROUP BY 1 ORDER BY 1`,
    { bind: callBinds(userId, purpose, span), type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    timeoutMs: row.timeoutMs,
    calls: count(row.calls),
    timedOut: count(row.timedOut),
    timeoutRate: count(row.timedOut) / count(row.calls),
  }));
};

interface BucketCountsSql {
  bucket: number;
  answered: string;
  timedOut: string;
  errored: string;
}

// The calls per bucket, placed by width_bucket over the buckets' starts ($5).
const bucketCounts = async (
  userId: number,
  purpose: string,
  bounds: Bounds,
  buckets: Array<BucketSql>,
): Promise<Array<PickerBucket>> => {
  if (buckets.length === 0) return [];
  const rows = await sequelize.query<BucketCountsSql>(
    `SELECT width_bucket(m."createdAt", $5::timestamptz[]) AS "bucket",
            count(*) FILTER (WHERE ${ANSWERED}) AS "answered",
            count(*) FILTER (WHERE m."outcome" = 'timeout') AS "timedOut",
            count(*) FILTER (WHERE m."outcome" = 'error') AS "errored"
       FROM "modelCalls" m WHERE ${CALLS}
      GROUP BY 1`,
    {
      bind: [
        ...callBinds(userId, purpose, bounds),
        buckets.map((bucket) => bucket.from.toISOString()),
      ],
      type: QueryTypes.SELECT,
    },
  );
  const byBucket = new Map(rows.map((row) => [row.bucket, row]));
  return buckets.map((bucket, i) => {
    const row = byBucket.get(i + 1);
    return {
      from: bucket.from.toISOString(),
      to: bucket.to.toISOString(),
      answered: count(row?.answered ?? null),
      timedOut: count(row?.timedOut ?? null),
      errored: count(row?.errored ?? null),
    };
  });
};

interface CapChangeSql {
  at: Date;
  fromMs: number;
  toMs: number;
  bucket: number;
}

/*
 * The calls whose cap differs from the user's call before them. The window runs over every call
 * before the range's end, so the first call in the range is compared with the one before the
 * range; the range then keeps the changes that fall in it. $5 is the buckets' starts.
 */
const capChangesOver = async (
  userId: number,
  purpose: string,
  bounds: Bounds,
  buckets: Array<BucketSql>,
): Promise<Array<PickerCapChange>> => {
  if (buckets.length === 0) return [];
  const rows = await sequelize.query<CapChangeSql>(
    `SELECT c."at", c."before" AS "fromMs", c."timeoutMs" AS "toMs",
            width_bucket(c."at", $5::timestamptz[]) AS "bucket"
       FROM (SELECT m."createdAt" AS "at", m."timeoutMs",
                    lag(m."timeoutMs") OVER (ORDER BY m."createdAt", m."id") AS "before"
               FROM "modelCalls" m
              WHERE m."userId" = $1 AND m."purpose" = $2::text AND m."createdAt" < $4::timestamptz
            ) c
      WHERE c."before" IS NOT NULL AND c."before" <> c."timeoutMs"
        AND ($3::timestamptz IS NULL OR c."at" >= $3::timestamptz)
      ORDER BY c."at"`,
    {
      bind: [
        ...callBinds(userId, purpose, bounds),
        buckets.map((bucket) => bucket.from.toISOString()),
      ],
      type: QueryTypes.SELECT,
    },
  );
  return rows.map((row) => ({
    at: row.at.toISOString(),
    fromMs: row.fromMs,
    toMs: row.toMs,
    bucket: row.bucket - 1,
  }));
};

interface AgentSql extends FiguresSql, SpreadColumns<'tok'> {
  agentId: string | null;
  name: string | null;
  offeredPerCall: string;
}

// One row per agent with calls in the range, and one for the calls of deleted agents (agentId null).
const agentsOver = async (
  userId: number,
  purpose: string,
  bounds: Bounds,
): Promise<Array<AgentSql>> =>
  sequelize.query<AgentSql>(
    `SELECT m."agentId", a."name", ${FIGURES},
            ${spreadColumns(CALL_TOKENS, 'tok', ANSWERED)},
            avg(m."ruleCount") AS "offeredPerCall"
       FROM "modelCalls" m
       LEFT JOIN "agents" a ON a."id" = m."agentId" AND a."userId" = m."userId"
      WHERE ${CALLS}
      GROUP BY m."agentId", a."name"
      ORDER BY count(*) DESC, a."name" NULLS LAST`,
    { bind: callBinds(userId, purpose, bounds), type: QueryTypes.SELECT },
  );

/*
 * An agent's relevance rules: those it carries now, with the rules its calls picked in the range
 * that it does not (a project's, or one it dropped), each with its picks; most picked first.
 */
const relevanceRulesOf = (agentId: number | null, effects: RuleEffects): Array<PickerAgentRule> => {
  const picks = effects.picksByAgent.get(agentId) ?? new Map<number, number>();
  return effects.rules
    .filter(
      (rule) =>
        rule.trigger === triggerBy.RELEVANCE &&
        (picks.has(rule.id) || (agentId !== null && rule.carriedBy.some((a) => a.id === agentId))),
    )
    .map((rule) => ({ ruleId: rule.id, name: rule.name, picked: picks.get(rule.id) ?? 0 }))
    .sort((a, b) => b.picked - a.picked || a.name.localeCompare(b.name) || a.ruleId - b.ruleId);
};

const agentRow = (row: AgentSql, effects: RuleEffects): PickerAgent => {
  const id = row.agentId === null ? null : Number(row.agentId);
  const calls = count(row.calls);
  const answered = count(row.answered);
  const latency = spreadOf(row, 'lat');
  // a group has at least one call, so it has a latency
  if (latency === null) throw new Error('A group of calls had no latency');
  return {
    id,
    name: row.name,
    calls,
    answered,
    timedOut: count(row.timedOut),
    errored: count(row.errored),
    timeoutRate: count(row.timedOut) / calls,
    latencyMs: latency,
    tokens: spreadOf(row, 'tok'),
    picksPerCall: ratio(count(row.picked), answered),
    pickedNone: ratio(count(row.pickedNone), answered),
    rulesOffered:
      id === null
        ? 0
        : effects.rules.filter(
            (rule) =>
              rule.trigger === triggerBy.RELEVANCE && rule.carriedBy.some((a) => a.id === id),
          ).length,
    offeredPerCall: Number(row.offeredPerCall),
    estimatedUsd: numberOrNull(row.usd),
    relevanceRules: relevanceRulesOf(id, effects),
  };
};

const panelOf = (now: Totals, caps: Array<PickerCap>): PickerPanel => {
  const perCall = (n: number): number => (now.answered === 0 ? 0 : n / now.answered);
  const mean = now.answeredTokens;
  return {
    calls: now.calls,
    answered: now.answered,
    timedOut: now.timedOut,
    errored: now.errored,
    caps,
    latencyMs: { average: now.latencyAvg, p95: now.latencyP95 },
    tokens: now.tokens,
    tokensPerAnswered:
      now.answered === 0
        ? null
        : {
            input: perCall(mean.input),
            cacheWrite: perCall(mean.cacheWrite),
            cacheRead: perCall(mean.cacheRead),
            output: perCall(mean.output),
            total: perCall(mean.total),
          },
    offered: { picked: now.picked, offered: now.offered, rate: ratio(now.picked, now.offered) },
    estimatedUsd: now.usd,
  };
};

// A tile: the figure in the range and in the range before (null for `all`).
const tile = (
  now: Totals,
  before: Totals | null,
  figure: (totals: Totals) => number | null,
): { value: number | null; previous: number | null } => ({
  value: figure(now),
  previous: before === null ? null : figure(before),
});

/** The Rules and picker tab over the range (bounds from pickerRange.ts resolvePickerRange). */
export const usagePicker = async (
  userId: number,
  purpose: UsagePicker['purpose'],
  bounds: Bounds,
): Promise<UsagePicker> => {
  const buckets = await bucketsOf(bounds);
  const [now, before, caps, chart, capChanges, agents, effects] = await Promise.all([
    totalsOver(userId, purpose, bounds),
    bounds.previous === null ? null : totalsOver(userId, purpose, bounds.previous),
    capsOver(userId, purpose, bounds),
    bucketCounts(userId, purpose, bounds, buckets),
    capChangesOver(userId, purpose, bounds, buckets),
    agentsOver(userId, purpose, bounds),
    ruleEffects(userId, purpose, bounds),
  ]);
  return {
    purpose,
    range: rangeOf(bounds),
    tiles: {
      calls: {
        value: now.calls,
        previous: before === null ? null : before.calls,
        answeredShare: tile(now, before, (t) => t.answeredShare),
      },
      timedOut: { ...tile(now, before, (t) => t.timeoutRate), caps: caps.length > 1 ? caps : [] },
      latencyMs: {
        average: tile(now, before, (t) => t.latencyAvg),
        p95: tile(now, before, (t) => t.latencyP95),
      },
      picksPerCall: tile(now, before, (t) => t.picksPerCall),
      tokens: tile(now, before, (t) => t.tokens.total),
      pickedNone: tile(now, before, (t) => t.pickedNone),
    },
    panel: panelOf(now, caps),
    size: bounds.bucket.size,
    buckets: chart,
    capChanges,
    agents: agents.map((row) => agentRow(row, effects)),
    rules: effects.rules,
    neverPicked: effects.neverPicked,
    alwaysByTokens: effects.alwaysByTokens,
  };
};
