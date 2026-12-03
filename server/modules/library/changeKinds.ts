import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import Role from '../../database/models/Role';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import { AgentInputSchema, AgentUpdateSchema } from '../../../shared/validation/Agent';
import type {
  LibraryChangeApproval,
  AgentChangeFields,
  GitChangeFields,
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryDeleteImpact,
  OrgProposedFields,
  ProjectChangeFields,
  RuleChangeFields,
  RunbookChangeFields,
  SshAccessChangeFields,
  SshAccessStanding,
  ToolchainRequestChangeFields,
} from '../../../shared/validation/LibraryChange';
import {
  ORG_CHART_NAME,
  OrgChartFieldsSchema,
  OrgProposedFieldsSchema,
} from '../../../shared/validation/LibraryChange';
import type { FieldKind } from '../../../shared/utils/threeWayMerge';
import { applyChartEdits } from '../../../shared/utils/orgEdits';
import { OrgEditsSchema } from '../../../shared/validation/Org';
import type { OrgShape } from '../../../shared/validation/Org';
import { chartShape, findChart, holdChartLock, writeChartEdits } from '../org/org';
import { ProjectUpdateSchema } from '../../../shared/validation/Project';
import { RuleInputSchema, RuleUpdateSchema } from '../../../shared/validation/Rule';
import { RoleInputSchema } from '../../../shared/validation/Role';
import { RunbookInputSchema, RunbookUpdateSchema } from '../../../shared/validation/Runbook';
import { findProject, updateProject } from '../projects/projects';
import { sshRequestSpec } from '../hostAccess/sshRequestSpec';
import { toolchainRequestSpec } from '../toolchains/toolchainRequestSpec';
import { gitChangeSpec } from '../worktrees/gated';
import { isAgentLive } from '../sessions/liveAgents';
import { pushAgents } from './agentStatus';
import { assertOwned, deleteAgent, saveAgent, updateAgent, viewsOf } from './agents';
import { LibraryError } from './errors';
import { assertProjectItem } from './projectItems';
import { publishRowUpdated } from './rowUpdated';
import { deleteRule, findRule, saveRule, updateRule, viewOfRule } from './rules';
import { deleteRole, findRole, renameRole, roleDeleteImpact, saveRole } from './roles';
import { deleteRunbook, findRunbook, saveRunbook, updateRunbook, viewOfRunbook } from './runbooks';

/*
 * The six kinds of item a change request is about, each through its own module (agents.ts,
 * rules.ts, runbooks.ts, roles.ts, projects/projects.ts, org/org.ts): how its fields are read and
 * checked, how a create or an update is applied, how an approved delete removes it and what that
 * takes away, and how the changed row is pushed. changes.ts decides when each runs. A project is
 * only ever an update of its description (write_project): its spec refuses a create, never deletes,
 * and keeps the name it reads. The org chart is only ever an update too (write_org,
 * docs/org-write-design.md): the item is the user's own chart, named by the user's id; its fields
 * are the chart's shape, and a proposal's edits are checked over that shape when proposed and
 * replayed through the chart's own writes when approved. A git action (kind git, worktrees/gated.ts)
 * is only ever a create: the request is the whole action, and approving it runs it; it has no item
 * to read, rename or delete, and its targetId once approved is what the action made or acted on. An
 * SSH access request (kind sshAccess, hostAccess/sshRequestSpec.ts) is the same: only a create, and
 * approving it writes the agent's SSH access layer, whose id is its targetId. A toolchain request
 * (kind toolchain, toolchains/toolchainRequestSpec.ts) is the same: only a create, and approving it
 * adds the version to the project's picks, whose targetId is the project's id.
 */

export const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

// What a merge may read: the proposal's user, in the proposal's transaction.
export interface MergeContext {
  userId: number;
  transaction: Transaction;
}

// What a kind of item needs for a change to be proposed and applied, each one the item's own module.
export interface KindSpec {
  // the item's fields now, or null when it does not exist or is another user's; `lock` holds its
  // row until the transaction ends
  current: (
    userId: number,
    id: number,
    transaction: Transaction | undefined,
    lock: boolean,
  ) => Promise<LibraryChangeFields | null>;
  // the given fields taken over `base` (null for a create); throws a LibraryError for a proposal the
  // item's own rules refuse that the schema cannot see (an org chart's line rules)
  merge: (
    base: LibraryChangeFields | null,
    given: Record<string, unknown>,
    context: MergeContext,
  ) => unknown;
  // the merged fields as the item's REST save would store them; throws ValiError
  validate: (operation: LibraryChangeOperation, input: unknown) => LibraryChangeFields;
  // throws a LibraryError for an id among the fields that is not the user's, or fields the item's
  // own save refuses for what is stored elsewhere (a project rule's agents); `targetId` is the item
  // changed, null for a create
  owned: (
    userId: number,
    targetId: number | null,
    fields: LibraryChangeFields,
    transaction: Transaction,
  ) => Promise<void>;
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
  // deletes the item through its own module's delete, inside the approval's transaction
  remove: (userId: number, id: number, transaction: Transaction) => Promise<void>;
  // what deleting the item takes away, read now (LibraryDeleteImpact)
  impact: (userId: number, id: number) => Promise<LibraryDeleteImpact>;
  // what the request's changedFields hold, when not the fields that differ (an org chart's: one
  // entry per edit)
  changed?: (base: LibraryChangeFields | null, proposed: LibraryChangeFields) => Array<string>;
  // why approving (or restoring) a pending request is refused for what is true now, or null; read
  // with the request's own fields, for a kind whose request depends on more than its item
  refusal?: (userId: number, proposed: LibraryChangeFields) => Promise<string | null>;
  // what the detail shows as the item's state now while the request waits, for a create that has no
  // item to read (an SSH access request: the agent's standing access)
  standing?: (userId: number, proposed: LibraryChangeFields) => Promise<SshAccessStanding>;
  // whether a new request replaces the proposer's pending ones of this kind whatever they ask for,
  // not only one of the same name: an agent has one SSH access request at a time
  replacesAny?: boolean;
  // the request as the owner approves it with a body of its own (an SSH access request: for another
  // time); the kinds that have none leave it out and are refused a body that asks for one
  approvedWith?: (
    userId: number,
    proposed: LibraryChangeFields,
    approval: LibraryChangeApproval,
    transaction: Transaction,
  ) => Promise<LibraryChangeFields>;
  // whether a new request starts in the chat of the session that asked, not in the Inbox
  startsInChat?: (proposed: LibraryChangeFields) => boolean;
  // how each field merges when a request is folded into another or reapplied onto the item as it is
  // now (shared/utils/threeWayMerge.ts). A kind without it is not folded (its request is a whole
  // action or grant, not a change to an item), except the org chart, which merges by replaying its
  // edits (changeFold.ts)
  fields?: Readonly<Record<string, FieldKind>>;
}

const agentFieldKinds = {
  name: 'scalar',
  // one line
  description: 'scalar',
  definition: 'text',
  defaultModel: 'scalar',
  defaultEffort: 'scalar',
  tools: 'set',
  roleIds: 'set',
  ruleIds: 'set',
  runbookIds: 'set',
  projectIds: 'set',
  mcpServerIds: 'set',
  excludedRuleIds: 'set',
  excludedRunbookIds: 'set',
  defaultWatch: 'scalar',
  boardScope: 'scalar',
} as const satisfies Record<keyof AgentChangeFields, FieldKind>;

const ruleFieldKinds = {
  name: 'scalar',
  // one line
  description: 'scalar',
  content: 'text',
  trigger: 'scalar',
  roleIds: 'set',
  projectId: 'scalar',
} as const satisfies Record<keyof RuleChangeFields, FieldKind>;

const runbookFieldKinds = {
  name: 'scalar',
  description: 'scalar',
  content: 'text',
  roleIds: 'set',
  projectId: 'scalar',
} as const satisfies Record<keyof RunbookChangeFields, FieldKind>;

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
  agent: Omit<AgentChangeFields, 'description' | 'defaultWatch' | 'boardScope' | 'mcpServerIds'> & {
    mcpServerIds?: Array<number> | undefined;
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
  // a merged update always carries them (the item's own list under a request that left them out)
  mcpServerIds: agent.mcpServerIds ?? [],
  excludedRuleIds: agent.excludedRuleIds,
  excludedRunbookIds: agent.excludedRunbookIds,
  // a merged update always carries both; the defaults are the schema's, for the type
  defaultWatch: agent.defaultWatch ?? 'task',
  boardScope: agent.boardScope ?? 'reach',
});

// A rule's or runbook's projectId is always set here, null for a global item: an update schema's
// left-out projectId (keep it) has already been merged over the item's own.
const ruleFields = (rule: RuleChangeFields): RuleChangeFields => ({
  name: rule.name,
  description: rule.description,
  content: rule.content,
  trigger: rule.trigger,
  roleIds: rule.roleIds,
  projectId: rule.projectId ?? null,
});

const runbookFields = (runbook: RunbookChangeFields): RunbookChangeFields => ({
  name: runbook.name,
  description: runbook.description,
  content: runbook.content,
  roleIds: runbook.roleIds,
  projectId: runbook.projectId ?? null,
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

// A project's update with both fields required: a merged project change always carries both. The
// git approval switches are not in that update at all: they are the owner's alone, set through
// their own route (projects.ts updateGitApprovals), never a request's.
const ProjectChangeSchema = v.required(v.pick(ProjectUpdateSchema, ['name', 'description']));

const notByRequest = (what: string): LibraryError =>
  conflict(`A project is never ${what} by request: that stays the owner's.`);

const orgNotByRequest = (what: string): LibraryError =>
  conflict(`The org chart is never ${what} by request: a request edits the one chart there is.`);

const sshNotByRequest = (what: string): LibraryError =>
  conflict(`An SSH access request is never ${what}: it is asked for, then approved or rejected.`);

const gitNotByRequest = (what: string): LibraryError =>
  conflict(`A git action is never ${what}: it is asked for, then approved or rejected.`);

const toolchainNotByRequest = (what: string): LibraryError =>
  conflict(`A toolchain request is never ${what}: it is asked for, then approved or rejected.`);

// The user's agents by id, with their names: whom an org request may seat, and how its refusals
// name them.
export const agentNames = async (
  userId: number,
  transaction: Transaction,
): Promise<Map<number, string>> =>
  new Map(
    (await Agent.findAll({ attributes: ['id', 'name'], where: { userId }, transaction })).map(
      ({ id, name }) => [id, name],
    ),
  );

export const specs: Record<LibraryChangeKind, KindSpec> = {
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
    owned: async (userId, _targetId, fields, transaction) => {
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
    remove: async (userId, id, transaction) => deleteAgent(userId, id, transaction),
    impact: async (_userId, id) => Promise.resolve({ kind: 'agent', live: isAgentLive(id) }),
    fields: agentFieldKinds,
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
    owned: async (userId, targetId, fields, transaction) => {
      const { roleIds, projectId = null } = fields as RuleChangeFields;
      await rolesOwned(userId, roleIds, transaction);
      await assertProjectItem(
        userId,
        { kind: 'rule', id: targetId, projectId, roleIds },
        transaction,
      );
    },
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
    remove: async (userId, id, transaction) => deleteRule(userId, id, transaction),
    impact: async (userId, id) => ({
      kind: 'rule',
      agentCount: (await findRule(userId, id)).agentCount,
    }),
    fields: ruleFieldKinds,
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
    owned: async (userId, targetId, fields, transaction) => {
      const { roleIds, projectId = null } = fields as RunbookChangeFields;
      await rolesOwned(userId, roleIds, transaction);
      await assertProjectItem(
        userId,
        { kind: 'runbook', id: targetId, projectId, roleIds },
        transaction,
      );
    },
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
    remove: async (userId, id, transaction) => deleteRunbook(userId, id, transaction),
    impact: async (userId, id) => ({
      kind: 'runbook',
      agentCount: (await findRunbook(userId, id)).agentCount,
    }),
    fields: runbookFieldKinds,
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
    remove: async (userId, id, transaction) => deleteRole(userId, id, transaction),
    impact: async (userId, id) => ({ kind: 'role', ...(await roleDeleteImpact(userId, id)) }),
    fields: { name: 'scalar' },
  },
  project: {
    current: async (userId, id, transaction, lock) => {
      const row = await Project.findOne({ where: { id, userId }, ...lockOf(transaction, lock) });
      return row === null ? null : { name: row.name, description: row.description };
    },
    // the description is all a request gives; the name is the project's own, carried unchanged
    merge: (base, given) => ({
      ...base,
      ...defined({ description: given['description'] }),
    }),
    validate: (operation, input) => {
      if (operation !== 'update') throw notByRequest('created');
      const { name, description } = v.parse(ProjectChangeSchema, input);
      return { name, description };
    },
    // a description links to nothing
    owned: async () => Promise.resolve(),
    // the name never changes, so it is never taken
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, targetId, fields, transaction) => {
      if (targetId === null) throw notByRequest('created');
      const { name, description } = fields as ProjectChangeFields;
      return (await updateProject(userId, targetId, { name, description }, transaction)).id;
    },
    push: async (userId, id) => {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'project',
        row: (await findProject(userId, id)).get({ plain: true }),
      });
    },
    // libraryChanges_project_update_only (migration 56) keeps a project delete request out of the
    // table, and no tool proposes one
    remove: async () => Promise.reject(notByRequest('deleted')),
    impact: async () => Promise.reject(notByRequest('deleted')),
    // the name is carried unchanged, so only the one-line description can clash
    fields: { name: 'scalar', description: 'scalar' },
  },
  org: {
    // the user's one chart: the approval reads it under the chart lock, which the Design page's
    // writes take too, so nothing changes it between the stale check and the last edit
    current: async (userId, id, transaction, lock) => {
      if (id !== userId) return null;
      if (lock && transaction !== undefined) await holdChartLock(userId, transaction);
      return { name: ORG_CHART_NAME, ...(await chartShape(userId, transaction)) };
    },
    // the edits walked over the chart now; the first one the chart's rules refuse is the refusal
    merge: async (base, given, { userId, transaction }) => {
      const edits = v.parse(OrgEditsSchema, given['edits']);
      const result = applyChartEdits(
        v.parse(OrgChartFieldsSchema, base) satisfies OrgShape,
        edits,
        await agentNames(userId, transaction),
      );
      if ('refusal' in result) throw conflict(result.refusal);
      return { name: ORG_CHART_NAME, ...result.shape, edits };
    },
    validate: (operation, input) => {
      if (operation !== 'update') throw orgNotByRequest('created');
      return v.parse(OrgProposedFieldsSchema, input);
    },
    // merge checked every agent is the user's
    owned: async () => Promise.resolve(),
    // the chart's name is a label, never taken
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields, transaction) => {
      const changedAgentIds = await writeChartEdits(
        userId,
        (fields as OrgProposedFields).edits,
        transaction,
      );
      // agents whose projects came or went with a group edit: their rows go out once it commits
      transaction.afterCommit(async () => pushAgents(userId, changedAgentIds));
      return userId;
    },
    push: async (userId) => {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'orgChart',
        row: await findChart(userId),
      });
    },
    // libraryChanges_org_update_only (migration 57) keeps an org delete request out of the table
    remove: async () => Promise.reject(orgNotByRequest('deleted')),
    impact: async () => Promise.reject(orgNotByRequest('deleted')),
    // one entry per edit, its kind of edit: what the Inbox's list row counts
    changed: (_base, proposed) => (proposed as OrgProposedFields).edits.map(({ op }) => op),
  },
  git: {
    // nothing exists before it runs: a git request is always a create (migration 71)
    current: async () => Promise.resolve(null),
    merge: (_base, given) => given,
    validate: (operation, input) => gitChangeSpec.validate(operation, input),
    owned: async (userId, _targetId, fields) =>
      gitChangeSpec.owned(userId, fields as GitChangeFields),
    // two requests for the same action replace each other by name; none is ever taken
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields) =>
      gitChangeSpec.apply(userId, fields as GitChangeFields),
    // the action pushes the rows it changes itself (worktrees/store.ts publishWorktree)
    push: async () => Promise.resolve(),
    remove: async () => Promise.reject(gitNotByRequest('deleted')),
    impact: async () => Promise.reject(gitNotByRequest('deleted')),
  },
  sshAccess: {
    // nothing exists before it is approved: an access request is always a create
    current: async () => Promise.resolve(null),
    merge: async (_base, given, { userId, transaction }) =>
      sshRequestSpec.merge(given, userId, transaction),
    validate: (operation, input) => sshRequestSpec.validate(operation, input),
    // merge read the agent as the user's own
    owned: async () => Promise.resolve(),
    // a request is replaced by the agent's next one, never by name
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields, transaction) =>
      sshRequestSpec.apply(userId, fields as SshAccessChangeFields, transaction),
    push: async (userId, id) => sshRequestSpec.push(userId, id),
    remove: async () => Promise.reject(sshNotByRequest('deleted')),
    impact: async () => Promise.reject(sshNotByRequest('deleted')),
    refusal: async (userId, proposed) =>
      sshRequestSpec.refusal(userId, proposed as SshAccessChangeFields),
    standing: async (userId, proposed) =>
      sshRequestSpec.standing(userId, proposed as SshAccessChangeFields),
    approvedWith: async (userId, proposed, { until }, transaction) =>
      until === undefined
        ? proposed
        : sshRequestSpec.withGranted(userId, proposed as SshAccessChangeFields, until, transaction),
    replacesAny: true,
    startsInChat: (proposed) => sshRequestSpec.startsInChat(proposed as SshAccessChangeFields),
  },
  toolchain: {
    // nothing exists before it is approved: a toolchain request is always a create
    current: async () => Promise.resolve(null),
    merge: async (_base, given, { userId, transaction }) =>
      toolchainRequestSpec.merge(given, userId, transaction),
    validate: (operation, input) => toolchainRequestSpec.validate(operation, input),
    // merge read the agent and the project as the user's own
    owned: async () => Promise.resolve(),
    // a request is replaced by the agent's next one, never by name
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields, transaction) =>
      toolchainRequestSpec.apply(userId, fields as ToolchainRequestChangeFields, transaction),
    push: async (userId, id) => toolchainRequestSpec.push(userId, id),
    remove: async () => Promise.reject(toolchainNotByRequest('deleted')),
    impact: async () => Promise.reject(toolchainNotByRequest('deleted')),
    refusal: async (userId, proposed) =>
      toolchainRequestSpec.refusal(userId, proposed as ToolchainRequestChangeFields),
    replacesAny: true,
  },
};

export const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);

// Whether the item still matches the snapshot a request was proposed against, over the fields that
// snapshot holds: a field added to the library after the request was made (defaultWatch and
// boardScope, migration 52) is not a change to the item, so it never makes a pending request stale.
export const unchangedSince = (current: object, base: object): boolean =>
  same(Object.fromEntries(Object.keys(base).map((key) => [key, Reflect.get(current, key)])), base);

// The fields `proposed` sets differently from `base`, in its own field order; for a create, all.
export const changedFieldsOf = (
  base: LibraryChangeFields | null,
  proposed: LibraryChangeFields,
): Array<string> =>
  Object.entries(proposed)
    .filter(
      ([field, value]) => base === null || !same((base as Record<string, unknown>)[field], value),
    )
    .map(([field]) => field);
