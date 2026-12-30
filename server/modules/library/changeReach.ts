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

const withItem = (library: Library, kind: ItemKind, item: LibraryItem): Library => {
  const key = kind === 'rule' ? 'rules' : 'runbooks';
  const others = library[key].filter((one) => one.id !== item.id);
  return { ...library, [key]: [...others, item] };
};

export const findChangeReach = async (userId: number, id: number): Promise<ChangeReach> => {
  const row = await detailRow(userId, id);
  if (row.kind !== 'rule' && row.kind !== 'runbook') {
    throw new LibraryError('Only a rule or runbook change has a reach', 'notFound');
  }
  const kind: ItemKind = row.kind;
  const proposed = row.proposed as RuleChangeFields | RunbookChangeFields;
  const before =
    row.targetId === null ? null : ((await findItemAgents(userId, kind)).get(row.targetId) ?? []);
  if (row.operation === 'delete') return { before, after: [] };
  const agents = await viewsOf(await Agent.findAll({ where: { userId } }));
  const projectId = proposed.projectId ?? null;
  if (projectId !== null) {
    return { before, after: agentsOfProject(agents, projectId) };
  }
  const itemId = row.targetId ?? NEW_ITEM_ID;
  const library = withItem(await loadLibrary(userId), kind, proposedItem(kind, itemId, proposed));
  return { before, after: agentsByItem(library, agents, kind).get(itemId) ?? [] };
};
