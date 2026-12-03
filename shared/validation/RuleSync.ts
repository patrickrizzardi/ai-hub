import * as v from 'valibot';
import { TaskViewSchema } from './Board';
import { RuleTriggerSchema } from './Rule';
import { objectMessage } from './Secret';

/*
 * The rules sync's unimportable-file cards (server/modules/rulesSync/unimportable.ts, card #519). When
 * the sync cannot take a project's `.claude/rules/*.md` file into the library it files an Inbox card
 * (a board task, blocked on the owner). These routes let the owner say what is wrong with the file,
 * fix the field on the card, and have the hub write the fixed file back to the repository and import
 * the rule; or dismiss the card. A card is told apart by its task id: it is one of
 * GET /rule-sync/unimportable.
 *
 * GET  /api/v1/rule-sync/unimportable                  { cards: UnimportableRuleCard[] }: the open
 *      cards (the owner has not answered), each with what is wrong with its file now. Another
 *      user's cards are not listed
 * GET  /api/v1/rule-sync/unimportable/:taskId          UnimportableRuleCard, open or closed (a card the
 *      owner fixed stays one until the sync's next pass finds the fixed file on the default branch,
 *      then it is a task like any other); 404 notUnimportableCard for a task that is not one of
 *      these cards, another user's included
 * POST /api/v1/rule-sync/unimportable/:taskId/check    UnimportableFieldsInput -> { problems }:
 *      what is wrong with the file if these fields were applied. Writes nothing; the "name is
 *      free" line under the field asks it as the owner types. 400 for a malformed body
 * POST /api/v1/rule-sync/unimportable/:taskId/fix      UnimportableFieldsInput (at least one
 *      field) -> UnimportableFixResult. Rewrites only the fields sent in the file (a rename changes
 *      only `name:`, and the file keeps its path), imports the rule into the project's library,
 *      closes the card done, and sends the file change through the rules-sync publish (a
 *      `hub/rules-sync-*` branch and pull request on a GitHub project; see `published`). Nothing is
 *      cut: a description over the limit is refused. Refusals, each `{ error, code, issues? }`:
 *        400 invalidField       a field is refused; `issues` has one entry per field (path `name` or
 *                               `description`) with the reason, as the card's problems word it
 *        400 nothingToChange    the body has neither field
 *        404 notUnimportableCard
 *        409 nameTaken          a rule of the user's already has the name (a global one or another
 *                               project's included); `issues` names `name`. Nothing was written
 *        409 cardClosed         the owner has answered the card already
 *        409 fileGone           the file is no longer on the default branch
 *        409 fileNotFixable     what is wrong is not a name or description the card can fix (a
 *                               frontmatter that is not YAML, a bad trigger, an empty body); dismiss
 *                               the card and fix the file in the repository
 *        409 projectNotReady    the project is not ready or its folder is not the hub's checkout
 * POST /api/v1/rule-sync/unimportable/:taskId/dismiss  no body -> UnimportableDismissResult. Closes
 *      the card (status cancelled) and imports nothing. The hub asks again only if the file changes.
 *      404 notUnimportableCard; 409 cardClosed
 * GET  /api/v1/rule-sync/conflicts                    { conflicts: RuleConflictView[] }: the open "Rule
 *      sync conflict" cards (the owner has not answered), oldest card first, each with the hub's and
 *      the repository's full text (never cut; null: that side deleted the file). Another user's
 *      conflicts are not listed. `label` is the rule name as on the card title; `defaultBranch` is the
 *      project's default branch now. A conflict whose project has no default branch is left out
 * Every write answers the full card row (`task`), which is also pushed as a `task` rowUpdated.
 */

// The most a rule's name and description may hold (LibraryItem.ts).
export const RULE_NAME_MAX = 120;
export const RULE_DESCRIPTION_MAX = 255;

// The rule a name clashes with.
export const RuleClashSchema = v.object({
  ruleId: v.number(),
  // null: a global rule; else the project the rule belongs to
  projectId: v.nullable(v.number()),
  projectName: v.nullable(v.string()),
});

export type RuleClash = v.InferOutput<typeof RuleClashSchema>;

/*
 * One thing wrong with the file, as the card says it. `message` is a sentence to show as it is.
 *   descriptionTooLong  the description is over the limit (`length` of `limit`); never cut by the hub
 *   nameTaken           another rule has the name (`clash`)
 *   fieldInvalid        the library refuses the `name` or `description` for another reason (empty,
 *                       more than one line, a name over the limit)
 *   fileUnfixable       something the card cannot fix: the frontmatter is not YAML or has a field
 *                       that is not text, the trigger is malformed, the body is empty, or the hub
 *                       cannot read the file. Only Dismiss applies
 */
export const RuleFileProblemSchema = v.variant('kind', [
  v.object({
    kind: v.literal('descriptionTooLong'),
    field: v.literal('description'),
    message: v.string(),
    value: v.string(),
    length: v.number(),
    limit: v.number(),
  }),
  v.object({
    kind: v.literal('nameTaken'),
    field: v.literal('name'),
    message: v.string(),
    value: v.string(),
    clash: RuleClashSchema,
  }),
  v.object({
    kind: v.literal('fieldInvalid'),
    field: v.picklist(['name', 'description']),
    message: v.string(),
    value: v.string(),
  }),
  v.object({ kind: v.literal('fileUnfixable'), field: v.literal('file'), message: v.string() }),
]);

export type RuleFileProblem = v.InferOutput<typeof RuleFileProblemSchema>;

// The fields the file states now, as the hub reads them (the file's own name and description, else
// the stem and the first heading); `trigger` is shown, never edited.
export const RuleFileFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
  trigger: RuleTriggerSchema,
});

export type RuleFileFieldsView = v.InferOutput<typeof RuleFileFieldsSchema>;

export const UnimportableRuleCardSchema = v.object({
  // the board task (an Inbox card) this describes
  taskId: v.number(),
  projectId: v.number(),
  projectName: v.string(),
  // the file's path in the repository, `.claude/rules/<name>.md`
  path: v.string(),
  // true while the owner has not answered the card
  open: v.boolean(),
  // false: the file has no frontmatter block (its name is its stem); null: the file cannot be read
  hasFrontmatter: v.nullable(v.boolean()),
  // what is wrong with the file on the default branch now; empty when nothing is (the sync imports
  // it by itself on its next pass and closes the card)
  problems: v.array(RuleFileProblemSchema),
  // null when the hub cannot read the file now
  fields: v.nullable(RuleFileFieldsSchema),
  // false when only Dismiss can answer: the file cannot be read, or a problem is fileUnfixable
  fixable: v.boolean(),
  limits: v.object({ nameMax: v.number(), descriptionMax: v.number() }),
  // the file on GitHub (the default branch); null for a project with no GitHub repository
  fileUrl: v.nullable(v.string()),
});

export type UnimportableRuleCard = v.InferOutput<typeof UnimportableRuleCardSchema>;

export const UnimportableRuleCardsSchema = v.object({ cards: v.array(UnimportableRuleCardSchema) });

export type UnimportableRuleCards = v.InferOutput<typeof UnimportableRuleCardsSchema>;

// The corrected fields: each is the whole new value, and one left out stays as the file has it.
export const UnimportableFieldsInputSchema = v.strictObject(
  { name: v.optional(v.string()), description: v.optional(v.string()) },
  objectMessage,
);

export type UnimportableFieldsInput = v.InferOutput<typeof UnimportableFieldsInputSchema>;

export const UnimportableCheckSchema = v.object({ problems: v.array(RuleFileProblemSchema) });

export type UnimportableCheck = v.InferOutput<typeof UnimportableCheckSchema>;

/*
 * Where the file change went, after the fix ran the rules sync's publish:
 *   pullRequest  GitHub pull request `number` (`url`) from `branch`, which the owner merges there
 *   branch       a project with no GitHub repository: `branch` of the hub's repository, its merge
 *                waiting in the owner's Inbox
 *   landed       the default branch has the fixed file already (a merge that ran at once, or a
 *                project whose default branch is not published yet)
 *   pending      not sent yet (GitHub could not be reached, or it refused): the rule is imported
 *                and the sync sends the file on its next pass
 */
export const RuleFilePublishedSchema = v.variant('kind', [
  v.object({
    kind: v.literal('pullRequest'),
    number: v.number(),
    url: v.string(),
    branch: v.string(),
  }),
  v.object({ kind: v.literal('branch'), branch: v.string() }),
  v.object({ kind: v.literal('landed') }),
  v.object({ kind: v.literal('pending') }),
]);

export type RuleFilePublished = v.InferOutput<typeof RuleFilePublishedSchema>;

export const UnimportableFixResultSchema = v.object({
  // the closed card
  task: TaskViewSchema,
  // the imported rule
  ruleId: v.number(),
  ruleName: v.string(),
  path: v.string(),
  published: RuleFilePublishedSchema,
});

export type UnimportableFixResult = v.InferOutput<typeof UnimportableFixResultSchema>;

export const UnimportableDismissResultSchema = v.object({ task: TaskViewSchema });

export type UnimportableDismissResult = v.InferOutput<typeof UnimportableDismissResultSchema>;

// One open rule-sync conflict (GET /rule-sync/conflicts): the two full texts the owner chooses between.
export const RuleConflictViewSchema = v.object({
  // the conflict card (an Inbox board task)
  taskId: v.number(),
  projectId: v.number(),
  // the file's path in the repository, `.claude/rules/<name>.md`
  path: v.string(),
  // the rule's name as on the card title (the path when the hub's rule is deleted)
  label: v.string(),
  defaultBranch: v.string(),
  // full text; null: deleted in the hub
  hubText: v.nullable(v.string()),
  // full text; null: deleted in the repository
  fileText: v.nullable(v.string()),
});

export type RuleConflictView = v.InferOutput<typeof RuleConflictViewSchema>;

export const RuleConflictViewsSchema = v.object({ conflicts: v.array(RuleConflictViewSchema) });

export type RuleConflictViews = v.InferOutput<typeof RuleConflictViewsSchema>;

/*
 * The stable codes a refusal from these routes answers with (ErrorResponse.ts `code`): each is
 * listed with its status and meaning above.
 */
export const ruleSyncErrorCodes = [
  'notUnimportableCard',
  'invalidField',
  'nothingToChange',
  'nameTaken',
  'cardClosed',
  'fileGone',
  'fileNotFixable',
  'projectNotReady',
] as const;

export type RuleSyncErrorCode = (typeof ruleSyncErrorCodes)[number];
