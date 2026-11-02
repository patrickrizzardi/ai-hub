import * as v from 'valibot';
import { claudeEffort, claudeModel } from './Claude';
import { boardScopes, watchKinds } from './Board';
import { RuleTriggerSchema } from './Rule';

/*
 * A library change request (libraryChanges, migrations 50 and 51; server/modules/library/
 * changes.ts): an agent holding write_agent, write_rule, write_runbook or write_role proposes a new
 * agent, rule, runbook or role, or a change to one, and nothing is applied until the owner approves
 * it. A role has only a name, so its change is a create or a rename; who holds a role is set from
 * the other side (roleIds on an agent, a rule or a runbook), and no request deletes anything. The owner decides from the
 * Inbox, where the request is shown as a diff of `base` (the item's fields when it was proposed)
 * against `proposed` (every field the item will have once applied). An approval re-reads the item
 * and refuses while it differs from `base` (`stale`), so the owner never applies a diff that is no
 * longer what the item would become; the request then stays pending and the owner can reject it.
 *
 * One agent has at most one pending request per item: proposing again for the same item (same kind
 * and targetId; for a create, same kind and requested name) while its earlier request is pending
 * replaces that request. The earlier one becomes `replaced` (decidedAt set, replacedById naming the
 * newer, nothing sent to the proposer), and the newer one is a request of its own whose `base` is
 * the item as it is then, not the earlier proposal. Another agent's request on the same item stays
 * separate.
 *
 * The routes, all scoped to the signed-in user (another user's request answers 404 like a missing
 * one):
 *   GET  /api/v1/library-changes?status=pending|decided|all   LibraryChangeEntry[], newest first;
 *        status defaults to pending, decided is approved, rejected and replaced together
 *   GET  /api/v1/library-changes/:id                          LibraryChangeDetail
 *   POST /api/v1/library-changes/:id/approve                  LibraryChangeDetail; 409 when the
 *        request is decided or replaced already, stale, a create whose name is taken now, or the apply failed
 *        (applyError is then set on the row and it stays pending)
 *   POST /api/v1/library-changes/:id/reject  { note? }        LibraryChangeDetail; 409 when decided
 *
 * A request created by an agent's tool call, replaced by a newer one, or decided or given an
 * applyError from another client, reaches the owner's open clients as a rowUpdated message of kind
 * libraryChange carrying the LibraryChangeEntry (RowUpdated.ts; a replacement pushes both rows); a client showing the detail reloads it on that message. Times
 * are ISO text, as they arrive in JSON.
 */

export const libraryChangeKinds = ['agent', 'rule', 'runbook', 'role'] as const;
export const libraryChangeOperations = ['create', 'update'] as const;
export const libraryChangeStatuses = ['pending', 'approved', 'rejected', 'replaced'] as const;

export type LibraryChangeKind = (typeof libraryChangeKinds)[number];
export type LibraryChangeOperation = (typeof libraryChangeOperations)[number];
export type LibraryChangeStatus = (typeof libraryChangeStatuses)[number];

// The fields of an item a change shows and sets: what the item's REST update takes, as it is stored.
export const AgentChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.nullable(v.string()),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.array(v.string()),
  roleIds: v.array(v.number()),
  ruleIds: v.array(v.number()),
  runbookIds: v.array(v.number()),
  projectIds: v.array(v.number()),
  excludedRuleIds: v.array(v.number()),
  excludedRunbookIds: v.array(v.number()),
  defaultWatch: v.picklist(watchKinds),
  boardScope: v.picklist(boardScopes),
});

export const RuleChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
  content: v.string(),
  trigger: RuleTriggerSchema,
  roleIds: v.array(v.number()),
});

export const RunbookChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
  content: v.string(),
  roleIds: v.array(v.number()),
});

export type AgentChangeFields = v.InferOutput<typeof AgentChangeFieldsSchema>;
export type RuleChangeFields = v.InferOutput<typeof RuleChangeFieldsSchema>;
// A role's one field; it is checked with the role's own REST schema (Role.ts RoleInputSchema).
export const RoleChangeFieldsSchema = v.object({
  name: v.string(),
});

export type RunbookChangeFields = v.InferOutput<typeof RunbookChangeFieldsSchema>;
export type RoleChangeFields = v.InferOutput<typeof RoleChangeFieldsSchema>;
export type LibraryChangeFields =
  AgentChangeFields | RuleChangeFields | RunbookChangeFields | RoleChangeFields;

/*
 * One request as the list shows it. targetId is the item changed; a create has none until it is
 * approved, then the item it made. targetName is the item's name when the change was proposed, or
 * for a create the name it asks for. The proposer's agent and session are null once deleted.
 * changedFields names the fields `proposed` sets differently from `base`, in field order; for a
 * create, every field. decisionNote is the owner's note on a rejection; applyError why the last
 * approval could not be applied, null otherwise. replacedById is the request that replaced this
 * one (status replaced), null otherwise.
 */
export const LibraryChangeEntrySchema = v.object({
  id: v.number(),
  kind: v.picklist(libraryChangeKinds),
  operation: v.picklist(libraryChangeOperations),
  targetId: v.nullable(v.number()),
  targetName: v.string(),
  proposerAgentId: v.nullable(v.number()),
  proposerAgentName: v.nullable(v.string()),
  proposerSessionId: v.nullable(v.string()),
  reason: v.string(),
  status: v.picklist(libraryChangeStatuses),
  changedFields: v.array(v.string()),
  decisionNote: v.nullable(v.string()),
  applyError: v.nullable(v.string()),
  createdAt: v.string(),
  decidedAt: v.nullable(v.string()),
  replacedById: v.nullable(v.number()),
});

export type LibraryChangeEntry = v.InferOutput<typeof LibraryChangeEntrySchema>;

/*
 * One request whole: the entry, `base` (null for a create), `proposed`, and `current`, the item's
 * fields now (null for a create not applied, or an item deleted since). `stale` is true only for a
 * pending request an approval would refuse for what changed under it: an update whose item differs
 * from `base` or is gone, or a create whose name the owner now uses for another rule or runbook.
 */
export const LibraryChangeDetailSchema = v.variant('kind', [
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('agent'),
    base: v.nullable(AgentChangeFieldsSchema),
    proposed: AgentChangeFieldsSchema,
    current: v.nullable(AgentChangeFieldsSchema),
    stale: v.boolean(),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('rule'),
    base: v.nullable(RuleChangeFieldsSchema),
    proposed: RuleChangeFieldsSchema,
    current: v.nullable(RuleChangeFieldsSchema),
    stale: v.boolean(),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('runbook'),
    base: v.nullable(RunbookChangeFieldsSchema),
    proposed: RunbookChangeFieldsSchema,
    current: v.nullable(RunbookChangeFieldsSchema),
    stale: v.boolean(),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('role'),
    base: v.nullable(RoleChangeFieldsSchema),
    proposed: RoleChangeFieldsSchema,
    current: v.nullable(RoleChangeFieldsSchema),
    stale: v.boolean(),
  }),
]);

export type LibraryChangeDetail = v.InferOutput<typeof LibraryChangeDetailSchema>;

export const LibraryChangeQuerySchema = v.object({
  status: v.optional(
    v.picklist(['pending', 'decided', 'all'], 'status must be pending, decided or all'),
    'pending',
  ),
});

export const NOTE_MAX_LENGTH = 2000;

// The owner's reason for a rejection; empty or only whitespace is no note.
export const LibraryChangeRejectSchema = v.object({
  note: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(NOTE_MAX_LENGTH, `note must be at most ${NOTE_MAX_LENGTH} characters`),
    ),
  ),
});

// Why an agent proposes the change, shown to the owner beside the diff.
export const LibraryChangeReasonSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'reason must say why you propose the change'),
  v.maxLength(NOTE_MAX_LENGTH, `reason must be at most ${NOTE_MAX_LENGTH} characters`),
);

// Fields a proposal gives; each one left out keeps the item's value, or for a create the default
// the item's REST create takes.
type Given<T> = { [K in keyof T]?: T[K] | undefined };

/*
 * What a write tool hands the hub (server/modules/claude/tools/writeLibrary.ts): the item, by id
 * for an update and null for a create, why, and the fields it sets. A rule's trigger arrives as its
 * kind with the globs beside it. roleIds, on every kind, is the whole list of the owner's roles the
 * item has after the change; left out it keeps the item's roles, or for a create gives it none.
 */
export type LibraryChangeProposal = { targetId: number | null; reason: string } & (
  | { kind: 'agent'; fields: Given<AgentChangeFields> }
  | {
      kind: 'rule';
      fields: Given<Omit<RuleChangeFields, 'trigger'>> & {
        trigger?: RuleChangeFields['trigger']['by'] | undefined;
        globs?: Array<string> | undefined;
      };
    }
  | { kind: 'runbook'; fields: Given<RunbookChangeFields> }
  | { kind: 'role'; fields: Given<RoleChangeFields> }
);

export interface LibraryChangeAttributes {
  id: number;
  userId: number;
  proposerSessionId: string | null;
  proposerAgentId: number | null;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  changedFields: Array<string>;
  reason: string;
  status: LibraryChangeStatus;
  decisionNote: string | null;
  applyError: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  replacedById: number | null;
}
