import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { PlanLimitsSchema } from './PlanLimits';
import { objectMessage, SecretNameSchema, SecretViewSchema, TokenValueSchema } from './Secret';

/*
 * A Claude account a user's sessions run on. `name` is what the owner calls it ("Claude · Work"),
 * unique per user. Exactly one of a user's accounts is the default (isDefault, migration 66): the
 * account every project without its own runs on. `secretId` is its token in the secrets store
 * (Secret.ts, kind 'model'), null until the owner adds one: such an account exists but no session
 * can start on it.
 */
export const AccountSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  isDefault: v.boolean(),
  secretId: v.nullable(v.number()),
  weeklyReset: v.date(),
  // the plan's usage windows as the CLI last reported them; null until a run has (migration 47)
  planLimits: v.nullable(PlanLimitsSchema),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type AccountAttributes = v.InferOutput<typeof AccountSchema>;

export type AccountCreationAttributes = Optional<
  AccountAttributes,
  'id' | 'isDefault' | 'secretId' | 'planLimits' | 'createdAt' | 'updatedAt'
>;

const ProjectIdsSchema = v.pipe(
  v.array(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  v.maxLength(500),
);

/*
 * What POST /api/v1/accounts takes. token is optional: an account without one is saved and shows
 * as needing a token. A token is trimmed of surrounding whitespace (Secret.ts TokenValueSchema). A user's first account becomes the default whatever makeDefault says; a
 * later one only with makeDefault true.
 */
export const AccountCreateSchema = v.strictObject(
  {
    name: SecretNameSchema,
    token: v.optional(TokenValueSchema),
    makeDefault: v.optional(v.boolean(), false),
  },
  objectMessage,
);
export type AccountCreate = v.InferOutput<typeof AccountCreateSchema>;

/*
 * What PATCH /api/v1/accounts/:id takes; a field left out keeps what is stored.
 *  - name renames the account and its token.
 *  - makeDefault: true makes it the default, and the old default stops being one in the same
 *    transaction. There is no false: another account is made the default instead.
 *  - projectIds is the whole set of projects that run on this account: the ones listed move onto it
 *    (off whichever account they were on), and the ones on it that are not listed go back to
 *    following the default. [] takes every project off it.
 *  - token adds the account's token, or replaces it (trimmed, as on create). Removing it is
 *    DELETE /api/v1/accounts/:id/token.
 */
export const AccountPatchSchema = v.pipe(
  v.strictObject(
    {
      name: v.optional(SecretNameSchema),
      makeDefault: v.optional(
        v.literal(true, 'Only true: make another account the default instead'),
      ),
      projectIds: v.optional(ProjectIdsSchema),
      token: v.optional(TokenValueSchema),
    },
    objectMessage,
  ),
  v.check(
    (patch) => Object.values(patch).some((field) => field !== undefined),
    'Give at least one of name, makeDefault, projectIds and token',
  ),
);
export type AccountPatch = v.InferOutput<typeof AccountPatchSchema>;

// PUT /api/v1/projects/:id/account: the account one project runs on, null to follow the default.
export const ProjectAccountSchema = v.strictObject(
  { accountId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))) },
  objectMessage,
);

/*
 * An account as every answer shows it. status is 'needsToken' while it has no token (never given
 * one, or removed with DELETE /api/v1/accounts/:id/token), else 'ready'.
 * token is its token's view (Secret.ts SecretView: when it was saved, last used and last tested
 * with POST /api/v1/accounts/:id/test, never the value), null with none. projectIds are the
 * projects assigned to it; a project with no account of its own runs on the default, which the
 * client works out from the projects list.
 */
export const AccountViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  isDefault: v.boolean(),
  status: v.picklist(['ready', 'needsToken']),
  token: v.nullable(SecretViewSchema),
  projectIds: v.array(v.number()),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type AccountView = v.InferOutput<typeof AccountViewSchema>;
