import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import AgentRule from '../../database/models/AgentRule';
import AgentRuleExclusion from '../../database/models/AgentRuleExclusion';
import AgentRunbook from '../../database/models/AgentRunbook';
import AgentRunbookExclusion from '../../database/models/AgentRunbookExclusion';
import Project from '../../database/models/Project';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import type { ItemKind } from './agentLibrary';
import { LibraryError } from './errors';

const options = (transaction: Transaction | undefined): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

const quoted = (names: Array<string>): string => names.map((name) => `"${name}"`).join(', ');

export const assertProjectOwned = async (
  userId: number,
  projectId: number,
  transaction?: Transaction,
): Promise<void> => {
  const found = await Project.count({ where: { id: projectId, userId }, ...options(transaction) });
  if (found === 0) throw new LibraryError('No such project', 'notFound');
};

const projectItemNames = async (
  userId: number,
  kind: ItemKind,
  ids: ReadonlyArray<number>,
  transaction: Transaction | undefined,
): Promise<Array<string>> => {
  if (ids.length === 0) return [];
  const query = {
    attributes: ['name'],
    where: { id: [...ids], userId, projectId: { [Op.ne]: null } },
    ...options(transaction),
  };
  const rows = kind === 'rule' ? await Rule.findAll(query) : await Runbook.findAll(query);
  return rows.map(({ name }) => name).sort();
};

export const assertNotProjectItems = async (
  userId: number,
  { kind, ids, use }: { kind: ItemKind; ids: ReadonlyArray<number>; use: 'attach' | 'roles' },
  transaction?: Transaction,
): Promise<void> => {
  const names = await projectItemNames(userId, kind, ids, transaction);
  if (names.length === 0) return;
  const what =
    use === 'attach' ? 'cannot be attached to or excluded from an agent' : 'takes no roles';
  throw conflict(
    `${quoted(names)} ${names.length === 1 ? 'belongs' : 'belong'} to a project: a project ${kind} reaches every session in its project by itself and ${what}.`,
  );
};

export const assertProjectItem = async (
  userId: number,
  {
    kind,
    id: itemId,
    projectId,
    roleIds,
  }: {
    kind: ItemKind;
    id: number | null;
    projectId: number | null;
    roleIds: ReadonlyArray<number>;
  },
  transaction?: Transaction,
): Promise<void> => {
  if (projectId === null) return;
  await assertProjectOwned(userId, projectId, transaction);
  if (roleIds.length > 0) {
    throw conflict(
      `A project ${kind} takes no roles: it reaches every session in its project by itself. Save it with no roles.`,
    );
  }
  if (itemId === null) return;
  const where = kind === 'rule' ? { ruleId: itemId } : { runbookId: itemId };
  const query = { where, ...options(transaction) };
  const linked =
    kind === 'rule'
      ? (await AgentRule.count(query)) + (await AgentRuleExclusion.count(query))
      : (await AgentRunbook.count(query)) + (await AgentRunbookExclusion.count(query));
  if (linked > 0) {
    throw conflict(
      `This ${kind} is attached to or excluded by ${linked === 1 ? 'an agent' : `${linked} agents`}. Detach it from them first: a project ${kind} cannot be attached to or excluded from an agent.`,
    );
  }
};
