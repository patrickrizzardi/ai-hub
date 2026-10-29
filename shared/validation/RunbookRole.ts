import * as v from 'valibot';

export const RunbookRoleSchema = v.object({
  runbookId: v.number(),
  roleId: v.number(),
  // The owner of both the runbook and the role; the database rejects a link across users.
  userId: v.number(),
});

export type RunbookRoleAttributes = v.InferOutput<typeof RunbookRoleSchema>;
