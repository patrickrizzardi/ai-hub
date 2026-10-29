import * as v from 'valibot';

export const RuleRoleSchema = v.object({
  ruleId: v.number(),
  roleId: v.number(),
  // The owner of both the rule and the role; the database rejects a link across users.
  userId: v.number(),
});

export type RuleRoleAttributes = v.InferOutput<typeof RuleRoleSchema>;
