import type { ChangeReach } from '../../../shared/validation/ChangeReach';
import type {
  RuleChangeFields,
  RunbookChangeFields,
} from '../../../shared/validation/LibraryChange';
import Agent from '../../database/models/Agent';
import type { ItemKind, Library, LibraryItem } from './agentLibrary';
import { agentsByItem, loadLibrary } from './agentLibrary';
import { agentsOfProject, findItemAgents, viewsOf } from './agents';
import { detailRow } from './changeRead';
import { LibraryError } from './errors';

/*
 * Who a rule or runbook change reaches, before and after (shared/validation/ChangeReach.ts). The
 * rules are the Library's own, never a copy: a global item reaches the agents agentLibrary.ts's
 * resolver says get it (by hand, or through a shared role the agent has not excluded), a project
 * item the agents agentAccess.ts says may use its project. "After" runs that same resolver over the
 * library with the proposed item swapped in, so a role added or a project set is judged exactly as
 * it will be once approved.
 */

// A placeholder id for a create, which has none until approved; no agent holds it by hand.
const NEW_ITEM_ID = -1;

const proposedItem = (
  kind: ItemKind,
  id: number,
  proposed: RuleChangeFields | RunbookChangeFields,
): LibraryItem => ({
  id,
  name: proposed.name,
  description: proposed.description,
  trigger: kind === 'rule' && 'trigger' in proposed ? proposed.trigger.by : null,
  tokens: null,
  roleIds: [...proposed.roleIds],
});

// The library with the item at `id` replaced by `item`, or added when it was not a global one.
const withItem = (library: Library, kind: ItemKind, item: LibraryItem): Library => {
  const key = kind === 'rule' ? 'rules' : 'runbooks';
  const others = library[key].filter((one) => one.id !== item.id);
  return { ...library, [key]: [...others, item] };
};

// O(agents * items) time, O(agents) memory, over the whole library: who the request reaches now and
// after. A kind that is no rule or runbook has no reach and is refused as not found.
export const findChangeReach = async (userId: number, id: number): Promise<ChangeReach> => {
  const row = await detailRow(userId, id);
  if (row.kind !== 'rule' && row.kind !== 'runbook') {
    throw new LibraryError('Only a rule or runbook change has a reach', 'notFound');
  }
  const kind: ItemKind = row.kind;
  const proposed = row.proposed as RuleChangeFields | RunbookChangeFields;
  const before =
    row.targetId === null ? null : ((await findItemAgents(userId, kind)).get(row.targetId) ?? []);
  // a delete stores the item itself as `proposed`, which would read as "kept": an approved delete reaches no one
  if (row.operation === 'delete') return { before, after: [] };
  const agents = await viewsOf(await Agent.findAll({ where: { userId } }));
  // absent only on a request filed before items had projects, which was about a global item
  const projectId = proposed.projectId ?? null;
  if (projectId !== null) {
    return { before, after: agentsOfProject(agents, projectId) };
  }
  const itemId = row.targetId ?? NEW_ITEM_ID;
  const library = withItem(await loadLibrary(userId), kind, proposedItem(kind, itemId, proposed));
  return { before, after: agentsByItem(library, agents, kind).get(itemId) ?? [] };
};
