import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import type {
  AgentRuleItem,
  AgentRuleSection,
  AgentRunbookItem,
  AgentRunbookSection,
  RuleRef,
  RunbookRef,
  TokenTotals,
} from '../../../shared/validation/AgentLibrary';
import type { ItemAgent } from '../../../shared/validation/ItemAgents';
import type { RoleSummary } from '../../../shared/validation/Role';
import Role from '../../database/models/Role';
import Rule from '../../database/models/Rules';
import RuleRole from '../../database/models/RuleRole';
import Runbook from '../../database/models/Runbook';
import RunbookRole from '../../database/models/RunbookRole';

/*
 * Which rules and runbooks an agent gets, and why. The rules of the game (shared/validation/
 * AgentLibrary.ts, Role.ts, BulkAgent.ts) are decided here once, as pure functions over rows that
 * were already loaded, so the agent's detail, the role-impact answers, the bulk review and the
 * context a turn is built from cannot disagree:
 *
 *  - an item is attached when the agent has it by hand, or one of the agent's roles brings it in
 *    and the agent has not excluded it;
 *  - the sections, totals and deltas below are all derived from that one test.
 *
 * Nothing here touches the database except loadLibrary and the two effective-id readers at the end.
 */

// A rule or a runbook as the resolver sees it. `trigger` is null for a runbook, which is sent up
// front like an ALWAYS rule; `tokens` is the stored count of what the agent gets (a rule's
// content, a runbook's header).
export interface LibraryItem {
  id: number;
  name: string;
  description: string;
  trigger: RuleRef['trigger'] | null;
  tokens: number | null;
  roleIds: Array<number>;
}

export interface Library {
  // the user's roles, by name ignoring case
  roles: Array<RoleSummary>;
  rules: Array<LibraryItem>;
  runbooks: Array<LibraryItem>;
}

// What decides which items an agent gets.
export interface AgentItems {
  roleIds: Array<number>;
  ruleIds: Array<number>;
  runbookIds: Array<number>;
  excludedRuleIds: Array<number>;
  excludedRunbookIds: Array<number>;
}

export type ItemKind = 'rule' | 'runbook';

// Names compare ignoring case, then by id, so an order never depends on the database's collation.
const byName = (a: { id: number; name: string }, b: { id: number; name: string }): number => {
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  if (x !== y) return x < y ? -1 : 1;
  return a.id - b.id;
};

export const sortedByName = <T extends { id: number; name: string }>(items: Array<T>): Array<T> =>
  [...items].sort(byName);

/*
 * Why one item is or is not in one agent. `viaRoleIds` are the agent's roles (in the order given)
 * that bring the item in, whether or not the agent excluded it.
 */
interface ItemState {
  viaRoleIds: Array<number>;
  byHand: boolean;
  excluded: boolean;
  attached: boolean;
}

const stateOf = (
  item: LibraryItem,
  agentRoleIds: Array<number>,
  hand: ReadonlySet<number>,
  excluded: ReadonlySet<number>,
): ItemState => {
  const viaRoleIds = agentRoleIds.filter((roleId) => item.roleIds.includes(roleId));
  const byHand = hand.has(item.id);
  const isExcluded = excluded.has(item.id);
  return {
    viaRoleIds,
    byHand,
    excluded: isExcluded,
    attached: getsItem(byHand, viaRoleIds.length > 0, isExcluded),
  };
};

/*
 * The one rule for whether an agent gets a rule or runbook: attached by hand always wins, and a role
 * brings an item in unless the agent excluded it. Every resolver (the library views, the ids a turn
 * is built from, and a session view's stale items, sessions/sessions.ts) decides through this.
 */
export const getsItem = (byHand: boolean, viaRole: boolean, excluded: boolean): boolean =>
  byHand || (viaRole && !excluded);

/*
 * The one rule for whether a rule or runbook reaches a session (claude/context/loadContext.ts reads
 * every session's rows through it): a global item (projectId null) when the session's agent gets it
 * (`attached`, getsItem), a project item when the session is in its project, whatever the agent's
 * links say, and in no other session. A session with no project gets no project item. What the
 * item's trigger then does with it is the same either way.
 */
export const reachesSession = (
  itemProjectId: number | null,
  attached: boolean,
  sessionProjectId: number | null,
): boolean => (itemProjectId === null ? attached : itemProjectId === sessionProjectId);

// The ids of one kind an agent gets, from its hand-attached ids, the ids its roles bring in, and
// its exclusions.
const effectiveIds = (
  hand: Array<number>,
  viaRole: Array<number>,
  excluded: Array<number>,
): Array<number> => {
  const handSet = new Set(hand);
  const viaSet = new Set(viaRole);
  const excludedSet = new Set(excluded);
  return [...new Set([...hand, ...viaRole])]
    .filter((id) => getsItem(handSet.has(id), viaSet.has(id), excludedSet.has(id)))
    .sort((a, b) => a - b);
};

const itemsOf = (library: Library, kind: ItemKind): Array<LibraryItem> =>
  kind === 'rule' ? library.rules : library.runbooks;

const handOf = (agent: AgentItems, kind: ItemKind): ReadonlySet<number> =>
  new Set(kind === 'rule' ? agent.ruleIds : agent.runbookIds);

const excludedOf = (agent: AgentItems, kind: ItemKind): ReadonlySet<number> =>
  new Set(kind === 'rule' ? agent.excludedRuleIds : agent.excludedRunbookIds);

// The agent's roles that exist, by name: the order the library groups use.
export const agentRolesOf = (library: Library, roleIds: Array<number>): Array<RoleSummary> =>
  library.roles.filter((role) => roleIds.includes(role.id));

// The items of one kind the agent gets.
export const attachedItems = (
  library: Library,
  agent: AgentItems,
  kind: ItemKind,
): Array<LibraryItem> => {
  const roleIds = agentRolesOf(library, agent.roleIds).map((role) => role.id);
  const hand = handOf(agent, kind);
  const excluded = excludedOf(agent, kind);
  return itemsOf(library, kind).filter((item) => stateOf(item, roleIds, hand, excluded).attached);
};

// For every item of one kind, the agents that get it and why, in one pass over the agents (the
// ItemAgents.ts contract): the list GET /rules/:id/agents answers with, and, by its length, the
// `agentCount` of every row in the rule and runbook lists. Every item has an entry, empty when no
// agent gets it; each list is by agent name.
export const agentsByItem = (
  library: Library,
  agents: Array<AgentItems & { id: number; name: string }>,
  kind: ItemKind,
): Map<number, Array<ItemAgent>> => {
  const items = itemsOf(library, kind);
  const grouped = new Map<number, Array<ItemAgent>>(items.map((item) => [item.id, []]));
  for (const agent of sortedByName(agents)) {
    const roles = agentRolesOf(library, agent.roleIds);
    const roleIds = roles.map((role) => role.id);
    const hand = handOf(agent, kind);
    const excluded = excludedOf(agent, kind);
    for (const item of items) {
      const state = stateOf(item, roleIds, hand, excluded);
      if (!state.attached) continue;
      grouped.get(item.id)?.push({
        id: agent.id,
        name: agent.name,
        byHand: state.byHand,
        viaRoles: roles.filter((role) => state.viaRoleIds.includes(role.id)),
      });
    }
  }
  return grouped;
};

// The first role (by name) of `roleIds` that is among the item's, and the rest of the item's
// roles that are in `roleIds`.
const split = (
  roleIds: Array<number>,
  roles: Array<RoleSummary>,
): { first: RoleSummary | null; also: Array<number> } => {
  const [first = null, ...rest] = roles.filter((role) => roleIds.includes(role.id));
  return { first, also: rest.map((role) => role.id) };
};

const isOnDemand = (item: LibraryItem): boolean =>
  item.trigger === 'GLOB' || item.trigger === 'RELEVANCE';

// The tokens of items the agent sends up front and when triggered. `complete` is false while any
// item has no count yet, and both figures are then lower bounds.
export const totalsOf = (items: Array<LibraryItem>): TokenTotals => {
  const totals: TokenTotals = { upFront: 0, onDemand: 0, complete: true };
  for (const item of items) {
    if (item.tokens === null) {
      totals.complete = false;
    } else if (isOnDemand(item)) {
      totals.onDemand += item.tokens;
    } else {
      totals.upFront += item.tokens;
    }
  }
  return totals;
};

// The change in an agent's tokens when it gains some items and loses others (lost counts negative).
export const deltaOf = (gained: Array<LibraryItem>, lost: Array<LibraryItem>): TokenTotals => {
  const gain = totalsOf(gained);
  const loss = totalsOf(lost);
  return {
    upFront: gain.upFront - loss.upFront,
    onDemand: gain.onDemand - loss.onDemand,
    complete: gain.complete && loss.complete,
  };
};

export const ruleRef = (item: LibraryItem): RuleRef => ({
  id: item.id,
  name: item.name,
  tokens: item.tokens,
  trigger: item.trigger ?? 'ALWAYS',
});

export const runbookRef = (item: LibraryItem): RunbookRef => ({
  id: item.id,
  name: item.name,
  tokens: item.tokens,
});

interface Group<Item> {
  kind: 'via' | 'hand' | 'available';
  role: RoleSummary | null;
  items: Array<Item>;
}

/*
 * One tab for one agent, as AgentLibrary.ts describes it. `shape` turns an item and its state
 * into the wire item of the kind. A `hand` group and an `available` group with no items are left
 * out; a `via` group is always there, one for each role of the agent.
 */
const sectionOf = <Item extends { name: string; id: number }>(
  library: Library,
  agent: AgentItems,
  kind: ItemKind,
  shape: (item: LibraryItem, state: ItemState, alsoRoleIds: Array<number>) => Item,
): { groups: Array<Group<Item>>; attached: Array<LibraryItem> } => {
  const agentRoles = agentRolesOf(library, agent.roleIds);
  const agentRoleIds = agentRoles.map((role) => role.id);
  const hand = handOf(agent, kind);
  const excluded = excludedOf(agent, kind);

  const via = new Map<number, Array<Item>>(agentRoles.map((role) => [role.id, []]));
  const handItems: Array<Item> = [];
  const available = new Map<number | null, Array<Item>>();
  const attached: Array<LibraryItem> = [];

  for (const item of sortedByName(itemsOf(library, kind))) {
    const state = stateOf(item, agentRoleIds, hand, excluded);
    if (state.attached) attached.push(item);
    if (state.viaRoleIds.length > 0) {
      const { first, also } = split(
        agentRoleIds,
        agentRoles.filter((r) => item.roleIds.includes(r.id)),
      );
      via.get(first?.id ?? -1)?.push(shape(item, state, also));
    } else if (state.byHand) {
      handItems.push(shape(item, state, []));
    } else {
      const { first, also } = split(item.roleIds, library.roles);
      const key = first?.id ?? null;
      available.set(key, [...(available.get(key) ?? []), shape(item, state, also)]);
    }
  }

  const groups: Array<Group<Item>> = agentRoles.map((role) => ({
    kind: 'via',
    role,
    items: via.get(role.id) ?? [],
  }));
  if (handItems.length > 0) groups.push({ kind: 'hand', role: null, items: handItems });
  for (const role of library.roles) {
    const items = available.get(role.id);
    if (items !== undefined) groups.push({ kind: 'available', role, items });
  }
  const withoutRole = available.get(null);
  if (withoutRole !== undefined) groups.push({ kind: 'available', role: null, items: withoutRole });
  return { groups, attached };
};

export const ruleSection = (library: Library, agent: AgentItems): AgentRuleSection => {
  const { groups, attached } = sectionOf<AgentRuleItem>(
    library,
    agent,
    'rule',
    (item, state, alsoRoleIds) => ({
      ...ruleRef(item),
      description: item.description,
      attached: state.attached,
      byHand: state.byHand,
      excluded: state.excluded,
      alsoRoleIds,
    }),
  );
  return {
    groups,
    attachedCount: attached.length,
    totals: totalsOf(attached),
  };
};

export const runbookSection = (library: Library, agent: AgentItems): AgentRunbookSection => {
  const { groups, attached } = sectionOf<AgentRunbookItem>(
    library,
    agent,
    'runbook',
    (item, state, alsoRoleIds) => ({
      ...runbookRef(item),
      description: item.description,
      attached: state.attached,
      byHand: state.byHand,
      excluded: state.excluded,
      alsoRoleIds,
    }),
  );
  return {
    groups,
    attachedCount: attached.length,
    totals: totalsOf(attached),
  };
};

// The role that explains why an agent has an item, for the bulk review: null when it is attached
// by hand (which wins when both are true), else the first of the agent's roles that brings it in.
export const viaRoleOf = (
  library: Library,
  agent: AgentItems,
  kind: ItemKind,
  item: LibraryItem,
): RoleSummary | null => {
  if (handOf(agent, kind).has(item.id)) return null;
  const roles = agentRolesOf(library, agent.roleIds);
  return roles.find((role) => item.roleIds.includes(role.id)) ?? null;
};

/*
 * The database side. loadLibrary reads everything the resolver needs in five queries; rules and
 * runbooks are cheap rows, and the user's whole library is what every answer above is about. The
 * library is the global items only: a project item is never attached, so it is in no attachment
 * list, total, role impact or bulk review built here, and reaches sessions through reachesSession
 * alone. (The agent page shows it in a locked "In <project>" group, drawn from the Library's lists.)
 */
export const loadLibrary = async (userId: number, transaction?: Transaction): Promise<Library> => {
  const options = transaction === undefined ? {} : { transaction };
  // one after another: they share the transaction's one connection
  const roles = await Role.findAll({ where: { userId }, ...options });
  const rules = await Rule.findAll({ where: { userId, projectId: null }, ...options });
  const runbooks = await Runbook.findAll({ where: { userId, projectId: null }, ...options });
  const ruleLinks = await RuleRole.findAll({ where: { userId }, ...options });
  const runbookLinks = await RunbookRole.findAll({ where: { userId }, ...options });

  const group = <T extends { roleId: number }>(
    links: Array<T>,
    key: (link: T) => number,
  ): Map<number, Array<number>> => {
    const grouped = new Map<number, Array<number>>();
    for (const link of links) {
      grouped.set(key(link), [...(grouped.get(key(link)) ?? []), link.roleId]);
    }
    return grouped;
  };
  const ruleRoles = group(ruleLinks, (link) => link.ruleId);
  const runbookRoles = group(runbookLinks, (link) => link.runbookId);

  return {
    roles: sortedByName(roles.map(({ id, name }) => ({ id, name }))),
    rules: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      description: rule.description,
      trigger: rule.trigger.by,
      tokens: rule.contentTokens,
      roleIds: (ruleRoles.get(rule.id) ?? []).sort((a, b) => a - b),
    })),
    runbooks: runbooks.map((runbook) => ({
      id: runbook.id,
      name: runbook.name,
      description: runbook.description,
      trigger: null,
      tokens: runbook.headerTokens,
      roleIds: (runbookRoles.get(runbook.id) ?? []).sort((a, b) => a - b),
    })),
  };
};

/*
 * The ids of the rules and runbooks an agent has attached: what is attached by hand plus what the
 * agent's roles bring in, minus what it excluded. Two queries each, with no need to load the
 * user's whole library. A session's rows are these plus its project's items, through reachesSession
 * (claude/context/loadContext.ts), never these alone.
 */
export const effectiveRuleIds = async (
  agent: Pick<AgentItems, 'roleIds' | 'ruleIds' | 'excludedRuleIds'> & { userId: number },
): Promise<Array<number>> => {
  if (agent.roleIds.length === 0) return agent.ruleIds;
  const links = await RuleRole.findAll({
    attributes: ['ruleId'],
    where: { userId: agent.userId, roleId: { [Op.in]: agent.roleIds } },
  });
  return effectiveIds(
    agent.ruleIds,
    links.map((link) => link.ruleId),
    agent.excludedRuleIds,
  );
};

type RunbookItems = Pick<AgentItems, 'roleIds' | 'runbookIds' | 'excludedRunbookIds'>;

// What effectiveRunbookIds answers for each of these agents, from one read of the roles' links.
export const effectiveRunbookIdsFor = async (
  userId: number,
  agents: Array<RunbookItems & { id: number }>,
): Promise<Map<number, Array<number>>> => {
  const roleIds = [...new Set(agents.flatMap((agent) => agent.roleIds))];
  const links =
    roleIds.length === 0
      ? []
      : await RunbookRole.findAll({
          attributes: ['roleId', 'runbookId'],
          where: { userId, roleId: { [Op.in]: roleIds } },
        });
  return new Map(
    agents.map((agent) => [
      agent.id,
      agent.roleIds.length === 0
        ? agent.runbookIds
        : effectiveIds(
            agent.runbookIds,
            links
              .filter((link) => agent.roleIds.includes(link.roleId))
              .map((link) => link.runbookId),
            agent.excludedRunbookIds,
          ),
    ]),
  );
};

export const effectiveRunbookIds = async (
  agent: RunbookItems & { userId: number },
): Promise<Array<number>> => {
  const ids = (await effectiveRunbookIdsFor(agent.userId, [{ ...agent, id: 0 }])).get(0);
  if (ids === undefined) throw new Error('No runbook ids were read');
  return ids;
};
