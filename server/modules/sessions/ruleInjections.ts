import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * The record of which glob-triggered rules each session has been sent (migration 19), the store
 * context/globRules.ts decides with. Recording is also the decision: one INSERT ... ON CONFLICT DO
 * NOTHING, which returns only the rows it inserted, so of two calls racing for the same rule in
 * the same session exactly one gets it back.
 */

export interface RecordedRule {
  id: number;
  // the rule's owner, who must also own the session (the composite foreign keys refuse otherwise)
  userId: number;
}

// Records each rule as sent in the session and returns the ids this call recorded; a rule already
// recorded for the session is left out. Throws when the insert fails, recording nothing.
export const recordRuleInjections = async (
  sessionId: string,
  rules: Array<RecordedRule>,
): Promise<Set<number>> => {
  const inserted = await sequelize.query<{ ruleId: number }>(
    `INSERT INTO "sessionRuleInjections" ("sessionId", "ruleId", "userId", "createdAt")
     SELECT $1::uuid, rule.id, rule."userId", now()
     FROM unnest($2::bigint[], $3::bigint[]) AS rule (id, "userId")
     ON CONFLICT DO NOTHING
     RETURNING "ruleId"`,
    {
      bind: [sessionId, rules.map((rule) => rule.id), rules.map((rule) => rule.userId)],
      type: QueryTypes.SELECT,
    },
  );
  return new Set(inserted.map((row) => row.ruleId));
};

export const forgetRuleInjections = async (
  sessionId: string,
  ruleIds: Array<number>,
): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "sessionRuleInjections" WHERE "sessionId" = $1::uuid AND "ruleId" = ANY($2::bigint[])`,
    { bind: [sessionId, ruleIds], type: QueryTypes.DELETE },
  );
};
