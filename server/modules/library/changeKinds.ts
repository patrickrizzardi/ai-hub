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

export const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

export interface MergeContext {
  userId: number;
  transaction: Transaction;
}

export interface KindSpec {
  current: (
    userId: number,
    id: number,
    transaction: Transaction | undefined,
    lock: boolean,
  ) => Promise<LibraryChangeFields | null>;
  merge: (
    base: LibraryChangeFields | null,
    given: Record<string, unknown>,
    context: MergeContext,
  ) => unknown;
  validate: (operation: LibraryChangeOperation, input: unknown) => LibraryChangeFields;
  owned: (
    userId: number,
    targetId: number | null,
    fields: LibraryChangeFields,
    transaction: Transaction,
  ) => Promise<void>;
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
  remove: (userId: number, id: number, transaction: Transaction) => Promise<void>;
  impact: (userId: number, id: number) => Promise<LibraryDeleteImpact>;
  changed?: (base: LibraryChangeFields | null, proposed: LibraryChangeFields) => Array<string>;
  refusal?: (userId: number, proposed: LibraryChangeFields) => Promise<string | null>;
  standing?: (userId: number, proposed: LibraryChangeFields) => Promise<SshAccessStanding>;
  replacesAny?: boolean;
  approvedWith?: (
    userId: number,
    proposed: LibraryChangeFields,
    approval: LibraryChangeApproval,
    transaction: Transaction,
  ) => Promise<LibraryChangeFields>;
  startsInChat?: (proposed: LibraryChangeFields) => boolean;
  fields?: Readonly<Record<string, FieldKind>>;
}

const agentFieldKinds = {
  name: 'scalar',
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
  mcpServerIds: agent.mcpServerIds ?? [],
  excludedRuleIds: agent.excludedRuleIds,
  excludedRunbookIds: agent.excludedRunbookIds,
  defaultWatch: agent.defaultWatch ?? 'task',
  boardScope: agent.boardScope ?? 'reach',
});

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
    validate: (_operation, input) => ({ name: v.parse(RoleInputSchema, input).name }),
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
    merge: (base, given) => ({
      ...base,
      ...defined({ description: given['description'] }),
    }),
    validate: (operation, input) => {
      if (operation !== 'update') throw notByRequest('created');
      const { name, description } = v.parse(ProjectChangeSchema, input);
      return { name, description };
    },
    owned: async () => Promise.resolve(),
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
    remove: async () => Promise.reject(notByRequest('deleted')),
    impact: async () => Promise.reject(notByRequest('deleted')),
    fields: { name: 'scalar', description: 'scalar' },
  },
  org: {
    current: async (userId, id, transaction, lock) => {
      if (id !== userId) return null;
      if (lock && transaction !== undefined) await holdChartLock(userId, transaction);
      return { name: ORG_CHART_NAME, ...(await chartShape(userId, transaction)) };
    },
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
    owned: async () => Promise.resolve(),
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields, transaction) => {
      const changedAgentIds = await writeChartEdits(
        userId,
        (fields as OrgProposedFields).edits,
        transaction,
      );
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
    remove: async () => Promise.reject(orgNotByRequest('deleted')),
    impact: async () => Promise.reject(orgNotByRequest('deleted')),
    changed: (_base, proposed) => (proposed as OrgProposedFields).edits.map(({ op }) => op),
  },
  git: {
    current: async () => Promise.resolve(null),
    merge: (_base, given) => given,
    validate: (operation, input) => gitChangeSpec.validate(operation, input),
    owned: async (userId, _targetId, fields) =>
      gitChangeSpec.owned(userId, fields as GitChangeFields),
    nameTaken: async () => Promise.resolve(false),
    apply: async (userId, _targetId, fields) =>
      gitChangeSpec.apply(userId, fields as GitChangeFields),
    push: async () => Promise.resolve(),
    remove: async () => Promise.reject(gitNotByRequest('deleted')),
    impact: async () => Promise.reject(gitNotByRequest('deleted')),
  },
  sshAccess: {
    current: async () => Promise.resolve(null),
    merge: async (_base, given, { userId, transaction }) =>
      sshRequestSpec.merge(given, userId, transaction),
    validate: (operation, input) => sshRequestSpec.validate(operation, input),
    owned: async () => Promise.resolve(),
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
    current: async () => Promise.resolve(null),
    merge: async (_base, given, { userId, transaction }) =>
      toolchainRequestSpec.merge(given, userId, transaction),
    validate: (operation, input) => toolchainRequestSpec.validate(operation, input),
    owned: async () => Promise.resolve(),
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

export const unchangedSince = (current: object, base: object): boolean =>
  same(Object.fromEntries(Object.keys(base).map((key) => [key, Reflect.get(current, key)])), base);

export const changedFieldsOf = (
  base: LibraryChangeFields | null,
  proposed: LibraryChangeFields,
): Array<string> =>
  Object.entries(proposed)
    .filter(
      ([field, value]) => base === null || !same((base as Record<string, unknown>)[field], value),
    )
    .map(([field]) => field);
