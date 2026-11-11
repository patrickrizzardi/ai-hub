import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { triggerBy } from '../../../shared/validation/Rule';
import type { ItemAgent } from '../../../shared/validation/ItemAgents';
import type { RuleEffect, RuleInjectedInto } from '../../../shared/validation/UsagePicker';
import { findItemAgents } from '../library/agents';
import type { Bounds } from './range';
import { count } from './sql';

/*
 * What each rule costs and earns in a range (shared/validation/UsagePicker.ts RuleEffect): picks
 * from the picker's calls, injections from each session's record, and who carries the rule from the
 * Library's own resolver (library/agents.ts findItemAgents). Five statements, each a GROUP BY over
 * its table in the range, joined to the rules in memory:
 *
 *  - RULES         the user's rules
 *  - PICKS         per agent and rule, the answered calls that picked it (unnest of pickedRuleIds)
 *  - INJECTIONS    per rule and agent, the sessions it was sent into (sessionRuleInjections)
 *  - SESSIONS      per agent and project, the sessions created in the range, which is what an ALWAYS
 *                  rule reaches
 *  - findItemAgents  who carries each rule now
 *
 * sessionRuleInjections is read by its createdAt with no index on it (its keys are the session and
 * the rule), so INJECTIONS is a scan of the user's injections.
 */

interface RuleSql {
  id: string;
  name: string;
  trigger: { by: keyof typeof triggerBy; globs?: Array<string> };
  projectId: string | null;
  contentTokens: number | null;
}

const RULES = `SELECT r."id", r."name", r."trigger", r."projectId", r."contentTokens"
                 FROM "rules" r WHERE r."userId" = $1`;

interface PickSql {
  agentId: string | null;
  ruleId: string;
  picked: string;
}

// Binds $1 the user, $2 the purpose, $3 and $4 the range. A call names each rule it picked once
// (relevance/haikuPicker.ts parsePick), so the rows unnested from the calls are the calls.
const PICKS = `SELECT m."agentId", p."ruleId", count(*) AS "picked"
                 FROM "modelCalls" m
                 CROSS JOIN LATERAL unnest(m."pickedRuleIds") AS p("ruleId")
                WHERE m."userId" = $1 AND m."purpose" = $2::text AND m."outcome" = 'ok'
                  AND ($3::timestamptz IS NULL OR m."createdAt" >= $3::timestamptz)
                  AND m."createdAt" < $4::timestamptz
                GROUP BY 1, 2`;

interface InjectionSql {
  ruleId: string;
  agentId: string | null;
  name: string | null;
  sessions: string;
}

// Binds $1 the user, $2 and $3 the range.
const INJECTIONS = `SELECT i."ruleId", s."agentId", a."name", count(*) AS "sessions"
                      FROM "sessionRuleInjections" i
                      JOIN "sessions" s ON s."id" = i."sessionId"
                      LEFT JOIN "agents" a ON a."id" = s."agentId" AND a."userId" = i."userId"
                     WHERE i."userId" = $1
                       AND ($2::timestamptz IS NULL OR i."createdAt" >= $2::timestamptz)
                       AND i."createdAt" < $3::timestamptz
                     GROUP BY 1, 2, 3`;

interface SessionsSql {
  agentId: string | null;
  projectId: string | null;
  sessions: string;
}

const SESSIONS = `SELECT s."agentId", s."projectId", count(*) AS "sessions"
                    FROM "sessions" s
                   WHERE s."userId" = $1
                     AND ($2::timestamptz IS NULL OR s."createdAt" >= $2::timestamptz)
                     AND s."createdAt" < $3::timestamptz
                   GROUP BY 1, 2`;

const idOrNull = (id: string | null): number | null => (id === null ? null : Number(id));

export interface RuleEffects {
  rules: Array<RuleEffect>;
  neverPicked: Array<number>;
  alwaysByTokens: Array<number>;
  // the answered calls that picked each rule, by the call's agent (null for a deleted agent)
  picksByAgent: Map<number | null, Map<number, number>>;
}

// Most tokens added first, rules with none last, then by name and id.
const byTokensAdded = (a: RuleEffect, b: RuleEffect): number => {
  if (a.tokensAdded !== b.tokensAdded) {
    if (a.tokensAdded === null) return 1;
    if (b.tokensAdded === null) return -1;
    return b.tokensAdded - a.tokensAdded;
  }
  return a.name.localeCompare(b.name) || a.id - b.id;
};

/*
 * The sessions an ALWAYS rule reached: those created in the range (`rows`) that carry it in their
 * prompt. A project rule reaches every session in its project, whatever the agent's links say
 * (library/agentLibrary.ts reachesSession); a global one the sessions of the agents carrying it.
 */
const reachedBy = (rows: Array<SessionsSql>, rule: RuleSql, carriers: Array<ItemAgent>): number => {
  const carrying = new Set(carriers.map((agent) => agent.id));
  let total = 0;
  for (const row of rows) {
    const reached =
      rule.projectId === null
        ? row.agentId !== null && carrying.has(Number(row.agentId))
        : row.projectId === rule.projectId;
    if (reached) total += count(row.sessions);
  }
  return total;
};

const injectedInto = (rows: Array<InjectionSql>): Array<RuleInjectedInto> =>
  rows
    .map((row) => ({
      agentId: idOrNull(row.agentId),
      name: row.name,
      sessions: count(row.sessions),
    }))
    .sort((a, b) => b.sessions - a.sessions || (a.name ?? '').localeCompare(b.name ?? '') || 0);

/** Every rule of the user with its figures over the range, and the lists the page shows beside. */
export const ruleEffects = async (
  userId: number,
  purpose: string,
  bounds: Bounds,
): Promise<RuleEffects> => {
  const from = bounds.from === null ? null : bounds.from.toISOString();
  const to = bounds.to.toISOString();
  const [rules, picks, injections, sessions, carriers] = await Promise.all([
    sequelize.query<RuleSql>(RULES, { bind: [userId], type: QueryTypes.SELECT }),
    sequelize.query<PickSql>(PICKS, { bind: [userId, purpose, from, to], type: QueryTypes.SELECT }),
    sequelize.query<InjectionSql>(INJECTIONS, {
      bind: [userId, from, to],
      type: QueryTypes.SELECT,
    }),
    sequelize.query<SessionsSql>(SESSIONS, { bind: [userId, from, to], type: QueryTypes.SELECT }),
    findItemAgents(userId, 'rule'),
  ]);

  const picksByAgent = new Map<number | null, Map<number, number>>();
  const pickedBy = new Map<number, number>();
  for (const row of picks) {
    const agent = idOrNull(row.agentId);
    const ruleId = Number(row.ruleId);
    const n = count(row.picked);
    const own = picksByAgent.get(agent) ?? new Map<number, number>();
    own.set(ruleId, n);
    picksByAgent.set(agent, own);
    // one call has one agent, so a rule's picks are the sum over the agents
    pickedBy.set(ruleId, (pickedBy.get(ruleId) ?? 0) + n);
  }
  const injectedBy = new Map<number, Array<InjectionSql>>();
  for (const row of injections) {
    const ruleId = Number(row.ruleId);
    injectedBy.set(ruleId, [...(injectedBy.get(ruleId) ?? []), row]);
  }

  const effects = rules.map((rule): RuleEffect => {
    const id = Number(rule.id);
    const { by } = rule.trigger;
    const carriedBy = (carriers.get(id) ?? []).map(({ id: agentId, name }) => ({
      id: agentId,
      name,
    }));
    const own = injectedBy.get(id) ?? [];
    const injected = own.reduce((sum, row) => sum + count(row.sessions), 0);
    const relevance = by === triggerBy.RELEVANCE;
    const picked = relevance ? (pickedBy.get(id) ?? 0) : null;
    const sessionsReached =
      by === triggerBy.ALWAYS ? reachedBy(sessions, rule, carriers.get(id) ?? []) : injected;
    return {
      id,
      name: rule.name,
      trigger: by,
      globs: by === triggerBy.GLOB ? (rule.trigger.globs ?? []) : [],
      projectId: idOrNull(rule.projectId),
      tokens: rule.contentTokens,
      carriedBy,
      agents: carriedBy.length,
      picked,
      injected: by === triggerBy.ALWAYS ? null : injected,
      alreadySent: picked === null ? null : Math.max(0, picked - injected),
      sessions: sessionsReached,
      tokensAdded: rule.contentTokens === null ? null : rule.contentTokens * sessionsReached,
      injectedInto: injectedInto(own),
    };
  });
  effects.sort(byTokensAdded);
  return {
    rules: effects,
    neverPicked: effects
      .filter((e) => e.trigger === triggerBy.RELEVANCE && e.picked === 0)
      .map((e) => e.id),
    alwaysByTokens: effects.filter((e) => e.trigger === triggerBy.ALWAYS).map((e) => e.id),
    picksByAgent,
  };
};
