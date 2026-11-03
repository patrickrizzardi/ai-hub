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

/*
 * What a project rule or runbook may not be (shared/validation/LibraryItem.ts ItemProjectSchema).
 * A project item reaches every session in its project by itself (agentLibrary.ts reachesSession),
 * so it takes no roles, is attached to no agent by hand and is excluded by none: every write that
 * could give it one of those asks here first and is refused with a 'conflict' that says why. Its
 * project must be the caller's own, a 'notFound' otherwise, checked before any write so the
 * database's key never answers in its place.
 *
 * The resolver ignores a project item's roles and links anyway, so a link that slipped past these
 * checks (two saves racing) never changes what a session gets.
 */

const options = (transaction: Transaction | undefined): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

const quoted = (names: Array<string>): string => names.map((name) => `"${name}"`).join(', ');

// Throws 'notFound' unless the project is one of the user's own.
export const assertProjectOwned = async (
  userId: number,
  projectId: number,
  transaction?: Transaction,
): Promise<void> => {
  const found = await Project.count({ where: { id: projectId, userId }, ...options(transaction) });
  if (found === 0) throw new LibraryError('No such project', 'notFound');
};

// The names of the user's project items of one kind among these ids, in name order.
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

/*
 * Throws a 'conflict' when any of these ids is a project item: what an agent's hand-attached and
 * excluded lists, a bulk edit of agents and a bulk edit of item roles may never name. `use` says
 * what was asked of it.
 */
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

/*
 * Throws unless a rule or runbook may be saved with this project and these roles. `id` is the item
 * being updated, null for a create; `projectId` is the one it has after the save. A global
 * item passes. A project item needs a project of the user's, no roles, and, when it already
 * exists, no agent that has it by hand or excludes it: those links are the agents', so they are
 * removed there first rather than dropped here behind the owner's back.
 */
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
