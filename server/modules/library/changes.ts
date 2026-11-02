import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Role from '../../database/models/Role';
import LibraryChange from '../../database/models/LibraryChange';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import { AgentInputSchema, AgentUpdateSchema } from '../../../shared/validation/Agent';
import {
  LibraryChangeQuerySchema,
  LibraryChangeReasonSchema,
  LibraryChangeRejectSchema,
} from '../../../shared/validation/LibraryChange';
import type {
  AgentChangeFields,
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryChangeProposal,
  RuleChangeFields,
  RunbookChangeFields,
} from '../../../shared/validation/LibraryChange';
import { RuleInputSchema, RuleUpdateSchema } from '../../../shared/validation/Rule';
import { RoleInputSchema } from '../../../shared/validation/Role';
import { RunbookInputSchema, RunbookUpdateSchema } from '../../../shared/validation/Runbook';
import { pushAgents } from './agentStatus';
import { assertOwned, saveAgent, updateAgent, viewsOf } from './agents';
import { issuesText, LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';
import { findRule, saveRule, updateRule, viewOfRule } from './rules';
import { findRole, renameRole, saveRole } from './roles';
import { findRunbook, saveRunbook, updateRunbook, viewOfRunbook } from './runbooks';

/*
 * Library change requests (shared/validation/LibraryChange.ts has the shapes and the routes): what
 * an agent's write tool proposes, and the owner's approval or rejection of it. A proposal changes
 * nothing in the library; only an approval applies it.
 *
 * proposeChange is called by the hub op bound to the proposing session (sessions/hubLibraryWrite.ts).
 * For an update it reads the item (another user's id is the same 'notFound' as a missing one),
 * takes the fields the tool gave over the item's current fields, so `proposed` is the whole item
 * after the change and the diff against `base` shows exactly what changes, and checks the result
 * with the schema and ownership checks the item's own REST save uses (the shared schemas, the
 * library's assertOwned, and rolesOwned below, which tests roles as assertRolesOwned does and names
 * the ids it refuses). A proposal they refuse, a rule, runbook or role name the
 * owner already uses (a role's ignoring case, as its unique index does), a change that changes nothing, or one past MAX_PENDING_PER_AGENT pending from
 * one agent, throws (ValiError or LibraryError) and writes no row. A proposal for an item the same
 * agent already has a pending request for (same kind and targetId; for a create, same kind and
 * name) replaces that request in the same transaction: the earlier one is marked replaced, with
 * replacedById the new one, and does not count toward the cap. The new request's base is the item
 * as it is now. One agent's proposals run one at a time (its agents row is locked), so two at once
 * can neither both slip under the cap nor both stay pending for one item.
 *
 * approveChange locks the request and, for an update, the item, re-reads the item and refuses while
 * it differs from `base`, is gone, or the name it asks for is taken now (refusalOf), leaving the
 * request pending. Otherwise it applies `proposed` through the library's own save or update, in the
 * same transaction that marks the request approved, so the item and the status never disagree. An
 * apply that throws rolls both back; the error is then recorded as applyError on the still-pending
 * request. rejectChange marks it rejected with the owner's note. Only a pending request can be
 * decided; a second decision, or one on a replaced request, is a 'conflict'.
 *
 * Every write here (a new request, the one it replaced, a decision, an applyError) is pushed to the owner's clients as a
 * rowUpdated libraryChange with the request's entry, and an approval also pushes the item it
 * changed, as its own REST save would return it. Telling the proposing session is the caller's
 * (sessions/changeDecisions.ts), since that path belongs to the sessions module.
 */

export const MAX_PENDING_PER_AGENT = 25;

// The proposing session and its agent, both the user's, fixed by the hub op from the run.
export interface Proposer {
  userId: number;
  agentId: number;
  sessionId: string;
}

const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

// What a kind of item needs for a change to be proposed and applied, each one the item's own module.
interface KindSpec {
  // the item's fields now, or null when it does not exist or is another user's; `lock` holds its
  // row until the transaction ends
  current: (
    userId: number,
    id: number,
    transaction: Transaction | undefined,
    lock: boolean,
  ) => Promise<LibraryChangeFields | null>;
  // the given fields taken over `base` (null for a create)
  merge: (base: LibraryChangeFields | null, given: Record<string, unknown>) => unknown;
  // the merged fields as the item's REST save would store them; throws ValiError
  validate: (operation: LibraryChangeOperation, input: unknown) => LibraryChangeFields;
  // throws a LibraryError for an id among the fields that is not the user's
  owned: (userId: number, fields: LibraryChangeFields, transaction: Transaction) => Promise<void>;
  // whether another item of the user's has this name, where names are unique
  nameTaken: (
    userId: number,
    name: string,
    exceptId: number | null,
    transaction: Transaction | undefined,
  ) => Promise<boolean>;
  apply: (
    userId: number,
    targetId: number | null,
    fields: LibraryChangeFields,
    transaction: Transaction,
  ) => Promise<number>;
  push: (userId: number, id: number) => Promise<void>;
}

// Throws unless every role id is one of the user's roles, naming the ones that are not; the same
// test as a REST save's (roles.ts assertRolesOwned), worded for the agent that proposed them.
const rolesOwned = async (
  userId: number,
  roleIds: ReadonlyArray<number>,
  transaction: Transaction,
): Promise<void> => {
  if (roleIds.length === 0) return;
  const owned = new Set(
    (
      await Role.findAll({ attributes: ['id'], where: { id: [...roleIds], userId }, transaction })
    ).map(({ id }) => id),
  );
  const missing = roleIds.filter((id) => !owned.has(id));
  if (missing.length > 0) {
    throw new LibraryError(`roleIds: no such role: ${missing.join(', ')}`, 'notFound');
  }
};

const defined = (given: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));

const lockOf = (
  transaction: Transaction | undefined,
  lock: boolean,
): { transaction?: Transaction; lock?: Transaction['LOCK']['UPDATE'] } =>
  transaction === undefined
    ? {}
    : { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) };

const agentFields = (
  agent: Omit<AgentChangeFields, 'description' | 'defaultWatch' | 'boardScope'> & {
    description?: string | null | undefined;
    defaultWatch?: AgentChangeFields['defaultWatch'] | undefined;
    boardScope?: AgentChangeFields['boardScope'] | undefined;
  },
): AgentChangeFields => ({
  name: agent.name,
  description: agent.description ?? null,
  definition: agent.definition,
  defaultModel: agent.defaultModel,
  defaultEffort: agent.defaultEffort,
  tools: agent.tools,
  roleIds: agent.roleIds,
  ruleIds: agent.ruleIds,
  runbookIds: agent.runbookIds,
  projectIds: agent.projectIds,
  excludedRuleIds: agent.excludedRuleIds,
  excludedRunbookIds: agent.excludedRunbookIds,
  // a merged update always carries both; the defaults are the schema's, for the type
  defaultWatch: agent.defaultWatch ?? 'task',
  boardScope: agent.boardScope ?? 'reach',
});

const ruleFields = (rule: RuleChangeFields): RuleChangeFields => ({
  name: rule.name,
  description: rule.description,
  content: rule.content,
  trigger: rule.trigger,
  roleIds: rule.roleIds,
});

const runbookFields = (runbook: RunbookChangeFields): RunbookChangeFields => ({
  name: runbook.name,
  description: runbook.description,
  content: runbook.content,
  roleIds: runbook.roleIds,
});

// A rule's trigger from the kind and globs a tool gave: globs alone change a GLOB rule's globs, and
// a GLOB rule given no globs keeps the ones it has.
const triggerOf = (
  base: RuleChangeFields['trigger'] | undefined,
  by: unknown,
  globs: unknown,
): unknown => {
  if (by === undefined && globs === undefined) return base;
  const next = by ?? base?.by;
  if (next === 'GLOB') {
    return { by: next, globs: globs ?? (base?.by === 'GLOB' ? base.globs : undefined) };
  }
  if (globs !== undefined) {
    throw conflict('globs: only a GLOB rule has globs; give trigger GLOB with them');
  }
  return { by: next };
};

// The table is one of three literals, never input; an id of 0 excepts nothing (ids start at 1).
// Role names are unique ignoring case (the index on (userId, lower(name)), roles.ts), so a role's
// name is taken by another one that differs only in case.
const nameTakenIn =
  (table: 'rules' | 'runbooks' | 'roles'): KindSpec['nameTaken'] =>
  async (userId, name, exceptId, transaction) =>
    (
      await sequelize.query(
        `SELECT 1 FROM "${table}" WHERE "userId" = :userId AND ${
          table === 'roles' ? 'lower("name") = lower(:name)' : '"name" = :name'
        } AND "id" <> :exceptId LIMIT 1`,
        {
          replacements: { userId, name, exceptId: exceptId ?? 0 },
          type: QueryTypes.SELECT,
          ...(transaction === undefined ? {} : { transaction }),
        },
      )
    ).length > 0;

const specs: Record<LibraryChangeKind, KindSpec> = {
  agent: {
    current: async (userId, id, transaction, lock) => {
      const row = await Agent.findOne({ where: { id, userId }, ...lockOf(transaction, lock) });
      if (row === null) return null;
      const [view] = await viewsOf([row], transaction);
      return view === undefined ? null : agentFields(view);
    },
    merge: (base, given) => ({ ...base, ...defined(given) }),
    validate: (operation, input) =>
      agentFields(v.parse(operation === 'create' ? AgentInputSchema : AgentUpdateSchema, input)),
    owned: async (userId, fields, transaction) => {
      const agent = fields as AgentChangeFields;
      await rolesOwned(userId, agent.roleIds, transaction);
      await assertOwned(userId, agent, transaction);
    },
    // agent names are not unique
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, targetId, fields, transaction) =>
      (targetId === null
        ? await saveAgent(userId, fields, transaction)
        : await updateAgent(userId, targetId, fields, transaction)
      ).id,
    push: async (userId, id) => pushAgents(userId, [id]),
  },
  rule: {
    current: async (userId, id, transaction, lock) => {
      const row = await Rule.findOne({ where: { id, userId }, ...lockOf(transaction, lock) });
      return row === null ? null : ruleFields(await viewOfRule(row, transaction));
    },
    merge: (base, given) => {
      const { trigger, globs, ...rest } = given;
      const rule = base as RuleChangeFields | null;
      return { ...rule, ...defined(rest), trigger: triggerOf(rule?.trigger, trigger, globs) };
    },
    validate: (operation, input) =>
      ruleFields(v.parse(operation === 'create' ? RuleInputSchema : RuleUpdateSchema, input)),
    owned: async (userId, fields, transaction) =>
      rolesOwned(userId, (fields as RuleChangeFields).roleIds, transaction),
    nameTaken: nameTakenIn('rules'),
    apply: async (userId, targetId, fields, transaction) =>
      (targetId === null
        ? await saveRule(userId, fields, transaction)
        : await updateRule(userId, targetId, fields, transaction)
      ).id,
    push: async (userId, id) => {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'rule',
        row: await findRule(userId, id),
      });
    },
  },
  runbook: {
    current: async (userId, id, transaction, lock) => {
      const row = await Runbook.findOne({ where: { id, userId }, ...lockOf(transaction, lock) });
      return row === null ? null : runbookFields(await viewOfRunbook(row, transaction));
    },
    merge: (base, given) => ({ ...base, ...defined(given) }),
    validate: (operation, input) =>
      runbookFields(
        v.parse(operation === 'create' ? RunbookInputSchema : RunbookUpdateSchema, input),
      ),
    owned: async (userId, fields, transaction) =>
      rolesOwned(userId, (fields as RunbookChangeFields).roleIds, transaction),
    nameTaken: nameTakenIn('runbooks'),
    apply: async (userId, targetId, fields, transaction) =>
      (targetId === null
        ? await saveRunbook(userId, fields, transaction)
        : await updateRunbook(userId, targetId, fields, transaction)
      ).id,
    push: async (userId, id) => {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'runbook',
        row: await findRunbook(userId, id),
      });
    },
  },
  role: {
    current: async (userId, id, transaction, lock) => {
      const row = await Role.findOne({ where: { id, userId }, ...lockOf(transaction, lock) });
      return row === null ? null : { name: row.name };
    },
    merge: (base, given) => ({ ...base, ...defined(given) }),
    // a create and a rename take the same body
    validate: (_operation, input) => ({ name: v.parse(RoleInputSchema, input).name }),
    // a role links to nothing
    owned: async () => Promise.resolve(),
    nameTaken: nameTakenIn('roles'),
    apply: async (userId, targetId, fields, transaction) =>
      (targetId === null
        ? await saveRole(userId, fields, transaction)
        : await renameRole(userId, targetId, fields, transaction)
      ).id,
    push: async (userId, id) => {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'role',
        row: (await findRole(userId, id)).get({ plain: true }),
      });
    },
  },
};

const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);

// Whether the item still matches the snapshot a request was proposed against, over the fields that
// snapshot holds: a field added to the library after the request was made (defaultWatch and
// boardScope, migration 52) is not a change to the item, so it never makes a pending request stale.
const unchangedSince = (current: object, base: object): boolean =>
  same(Object.fromEntries(Object.keys(base).map((key) => [key, Reflect.get(current, key)])), base);

// The fields `proposed` sets differently from `base`, in its own field order; for a create, all.
const changedFieldsOf = (
  base: LibraryChangeFields | null,
  proposed: LibraryChangeFields,
): Array<string> =>
  Object.entries(proposed)
    .filter(
      ([field, value]) => base === null || !same((base as Record<string, unknown>)[field], value),
    )
    .map(([field]) => field);

// Holds the proposing agent's row for the transaction: its proposals, the replacing of its earlier
// ones and the cap on them run one at a time.
const holdProposer = async (proposer: Proposer, transaction: Transaction): Promise<void> => {
  const held = await sequelize.query(
    `SELECT "id" FROM "agents" WHERE "id" = :agentId AND "userId" = :userId FOR NO KEY UPDATE`,
    {
      replacements: { agentId: proposer.agentId, userId: proposer.userId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  if (held.length === 0) throw new LibraryError('Your agent no longer exists', 'notFound');
};

/*
 * The proposing agent's pending requests the new one replaces: those for the same item, by kind
 * and targetId for an update, by kind and the name it asks for for a create. Another agent's are
 * never among them. Read under the agent's lock (holdProposer), so there is at most one.
 */
const predecessorsOf = async (
  proposer: Proposer,
  proposal: { kind: LibraryChangeKind; targetId: number | null; name: string },
  transaction: Transaction,
): Promise<Array<number>> =>
  (
    await sequelize.query<{ id: number }>(
      `SELECT "id" FROM "libraryChanges"
       WHERE "userId" = :userId AND "proposerAgentId" = :agentId AND "status" = 'pending'
         AND "kind" = :kind AND (CASE WHEN :targetId::bigint IS NULL
           THEN "operation" = 'create' AND "proposed"->>'name' = :name
           ELSE "operation" = 'update' AND "targetId" = :targetId::bigint END)
       ORDER BY "id"`,
      {
        replacements: {
          userId: proposer.userId,
          agentId: proposer.agentId,
          kind: proposal.kind,
          targetId: proposal.targetId,
          name: proposal.name,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    )
  ).map(({ id }) => id);

// Refuses past the cap on the agent's pending requests; the ones this proposal replaces do not
// count, so proposing again for an item never runs into it.
const checkCap = async (
  proposer: Proposer,
  replacing: number,
  transaction: Transaction,
): Promise<void> => {
  const pending =
    (await LibraryChange.count({
      where: { userId: proposer.userId, proposerAgentId: proposer.agentId, status: 'pending' },
      transaction,
    })) - replacing;
  if (pending >= MAX_PENDING_PER_AGENT) {
    throw conflict(
      `You already have ${pending} changes waiting for the owner's decision, the most one agent may have. Wait for the owner to decide on them before you propose more.`,
    );
  }
};

const ENTRY_COLUMNS = `"c"."id", "c"."kind", "c"."operation", "c"."targetId",
  COALESCE("c"."base"->>'name', "c"."proposed"->>'name') AS "targetName",
  "c"."proposerAgentId", "a"."name" AS "proposerAgentName", "c"."proposerSessionId", "c"."reason",
  "c"."status", "c"."changedFields", "c"."decisionNote", "c"."applyError", "c"."createdAt",
  "c"."decidedAt", "c"."replacedById"`;

type EntryRow = Omit<LibraryChangeEntry, 'createdAt' | 'decidedAt'> & {
  createdAt: Date;
  decidedAt: Date | null;
};

const entryOf = ({ createdAt, decidedAt, ...row }: EntryRow): LibraryChangeEntry => ({
  ...row,
  createdAt: createdAt.toISOString(),
  decidedAt: decidedAt?.toISOString() ?? null,
});

const STATUSES = {
  pending: ['pending'],
  decided: ['approved', 'rejected', 'replaced'],
  all: ['pending', 'approved', 'rejected', 'replaced'],
} as const;

// The user's requests, newest first; status picks pending (the default), decided, or all.
export const findChanges = async (
  userId: number,
  query: unknown,
): Promise<Array<LibraryChangeEntry>> => {
  const { status } = v.parse(LibraryChangeQuerySchema, query ?? {});
  const rows = await sequelize.query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS}
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."status" IN (:statuses)
     ORDER BY "c"."createdAt" DESC, "c"."id" DESC`,
    { replacements: { userId, statuses: [...STATUSES[status]] }, type: QueryTypes.SELECT },
  );
  return rows.map(entryOf);
};

type DetailRow = EntryRow & { base: LibraryChangeFields | null; proposed: LibraryChangeFields };

const detailRow = async (userId: number, id: number): Promise<DetailRow> => {
  const [row] = await sequelize.query<DetailRow>(
    `SELECT ${ENTRY_COLUMNS}, "c"."base", "c"."proposed"
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."id" = :id`,
    { replacements: { userId, id }, type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new LibraryError('No such change', 'notFound');
  return row;
};

const findEntry = async (userId: number, id: number): Promise<LibraryChangeEntry> => {
  const { base: _base, proposed: _proposed, ...entry } = await detailRow(userId, id);
  return entryOf(entry);
};

type Decidable = Pick<
  LibraryChange,
  'id' | 'kind' | 'operation' | 'targetId' | 'base' | 'proposed'
>;

const STAYS_PENDING = 'It stays pending: reject it, and the agent can propose again.';

/*
 * Why approving the request now would be refused for what changed since it was proposed, or null:
 * an update whose item is gone or differs from `base`, or a name it asks for that another item of
 * the owner's now has. `current` is the item's fields now, null for a create.
 */
const refusalOf = async (
  userId: number,
  change: Decidable,
  current: LibraryChangeFields | null,
  transaction?: Transaction,
): Promise<string | null> => {
  const spec = specs[change.kind];
  if (change.operation === 'update') {
    if (current === null) return `The ${change.kind} it changes no longer exists.`;
    if (change.base === null || !unchangedSince(current, change.base)) {
      return `The ${change.kind} has changed since this change was proposed.`;
    }
  }
  const { name } = change.proposed;
  if (await spec.nameTaken(userId, name, change.targetId, transaction)) {
    return `You already have another ${change.kind} named ${name}.`;
  }
  return null;
};

const currentOf = async (
  userId: number,
  change: Decidable,
  transaction?: Transaction,
): Promise<LibraryChangeFields | null> =>
  change.targetId === null
    ? null
    : specs[change.kind].current(userId, change.targetId, transaction, transaction !== undefined);

// One request whole, with the item as it is now and whether an approval would be refused for it.
export const findChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  const row = await detailRow(userId, id);
  const current = await currentOf(userId, row);
  const stale = row.status === 'pending' && (await refusalOf(userId, row, current)) !== null;
  const { base, proposed, ...entry } = row;
  // the row's kind decides which field set base, proposed and current are; SQL cannot say so
  return { ...entryOf(entry), base, proposed, current, stale } as LibraryChangeDetail;
};

const publishChange = async (userId: number, id: number): Promise<void> => {
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'libraryChange',
    row: await findEntry(userId, id),
  });
};

// The new request, and the earlier one of the same agent's it replaced, if any.
export interface Proposed {
  entry: LibraryChangeEntry;
  replaced: Array<number>;
}

export const proposeChange = async (
  proposer: Proposer,
  proposal: LibraryChangeProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, proposal.reason);
  const spec = specs[proposal.kind];
  const operation = proposal.targetId === null ? 'create' : 'update';
  const { id, replaced } = await sequelize.transaction(async (transaction) => {
    await holdProposer(proposer, transaction);
    const base =
      proposal.targetId === null
        ? null
        : await spec.current(userId, proposal.targetId, transaction, false);
    if (proposal.targetId !== null && base === null) {
      throw new LibraryError(`No such ${proposal.kind}: ${proposal.targetId}`, 'notFound');
    }
    const proposed = spec.validate(operation, spec.merge(base, proposal.fields));
    await spec.owned(userId, proposed, transaction);
    if (await spec.nameTaken(userId, proposed.name, proposal.targetId, transaction)) {
      throw conflict(`name: you already have a ${proposal.kind} named ${proposed.name}`);
    }
    const changedFields = changedFieldsOf(base, proposed);
    if (changedFields.length === 0) {
      throw conflict(`This changes nothing: the ${proposal.kind} already has these fields.`);
    }
    const predecessors = await predecessorsOf(
      proposer,
      { kind: proposal.kind, targetId: proposal.targetId, name: proposed.name },
      transaction,
    );
    await checkCap(proposer, predecessors.length, transaction);
    const row = await LibraryChange.create(
      {
        userId,
        proposerSessionId: proposer.sessionId,
        proposerAgentId: proposer.agentId,
        kind: proposal.kind,
        operation,
        targetId: proposal.targetId,
        base,
        proposed,
        changedFields,
        reason,
      },
      { transaction },
    );
    if (predecessors.length > 0) {
      await LibraryChange.update(
        { status: 'replaced', decidedAt: new Date(), replacedById: row.id },
        { where: { id: predecessors, userId }, transaction },
      );
    }
    return { id: row.id, replaced: predecessors };
  });
  const entry = await findEntry(userId, id);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'libraryChange', row: entry });
  for (const old of replaced) await publishChange(userId, old);
  return { entry, replaced };
};

// The request, locked for the transaction; refused unless it is the user's and still pending.
const pendingChange = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<LibraryChange> => {
  const row = await LibraryChange.findOne({
    where: { id, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (row === null) throw new LibraryError('No such change', 'notFound');
  if (row.status === 'replaced') {
    throw conflict(`Change ${id} was replaced by change ${row.replacedById ?? 'a newer one'}.`);
  }
  if (row.status !== 'pending') throw conflict(`Change ${id} was ${row.status} already.`);
  return row;
};

// An error the apply step threw, carried out of the transaction so it is recorded after the
// rollback; nothing else in an approval is one.
class ApplyFailure extends Error {
  override readonly name = 'ApplyFailure';
  readonly reason: unknown;

  constructor(reason: unknown) {
    super('The approved change could not be applied');
    this.reason = reason;
  }
}

// The apply error as the owner reads it: a library refusal or a field the schema refused by name,
// anything else a fixed text (the error itself is logged by the route).
const applyErrorText = (error: unknown): string | null => {
  if (error instanceof LibraryError) return error.message;
  if (error instanceof v.ValiError) return issuesText(error);
  return null;
};

const recordApplyError = async (
  userId: number,
  id: number,
  failure: ApplyFailure,
): Promise<never> => {
  const text = applyErrorText(failure.reason);
  await LibraryChange.update(
    { applyError: text ?? 'The hub could not apply it.' },
    { where: { id, userId, status: 'pending' } },
  );
  await publishChange(userId, id);
  if (text === null) throw failure.reason;
  throw conflict(`Change ${id} could not be applied: ${text}. ${STAYS_PENDING}`);
};

// The applied item's row to the owner's clients. It comes after the commit, so a failed read is
// logged and never fails the approval (rowUpdated.ts: a client reloads over GET anyway).
const pushItem = async (userId: number, kind: LibraryChangeKind, id: number): Promise<void> => {
  try {
    await specs[kind].push(userId, id);
  } catch (error) {
    console.error(`Pushing the ${kind} ${id} an approved change applied failed`, error);
  }
};

export const approveChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  try {
    const { kind, targetId } = await sequelize.transaction(async (transaction) => {
      const change = await pendingChange(userId, id, transaction);
      const refusal = await refusalOf(
        userId,
        change,
        await currentOf(userId, change, transaction),
        transaction,
      );
      if (refusal !== null) {
        throw conflict(`Change ${id} was not applied: ${refusal} ${STAYS_PENDING}`);
      }
      const applied = await specs[change.kind]
        .apply(userId, change.targetId, change.proposed, transaction)
        .catch((error: unknown) => {
          throw new ApplyFailure(error);
        });
      await LibraryChange.update(
        { status: 'approved', decidedAt: new Date(), targetId: applied, applyError: null },
        { where: { id, userId }, transaction },
      );
      return { kind: change.kind, targetId: applied };
    });
    await pushItem(userId, kind, targetId);
  } catch (error) {
    if (error instanceof ApplyFailure) await recordApplyError(userId, id, error);
    throw error;
  }
  await publishChange(userId, id);
  return findChange(userId, id);
};

export const rejectChange = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  // a POST with no body is a rejection with no note
  const { note } = v.parse(
    LibraryChangeRejectSchema,
    typeof body === 'object' && body !== null ? body : {},
  );
  await sequelize.transaction(async (transaction) => {
    await pendingChange(userId, id, transaction);
    await LibraryChange.update(
      {
        status: 'rejected',
        decidedAt: new Date(),
        decisionNote: note === undefined || note === '' ? null : note,
      },
      { where: { id, userId }, transaction },
    );
  });
  await publishChange(userId, id);
  return findChange(userId, id);
};
