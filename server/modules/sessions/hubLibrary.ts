import { HubToolError } from '../claude/tools/contract';
import type {
  HubCaller,
  HubOps,
  LibraryAgentEntry,
  LibraryItemListEntry,
  LibraryListEntry,
  LibraryProjectEntry,
  LibraryRef,
  LibraryRoleEntry,
  LibraryRoleListEntry,
  LibraryRuleEntry,
  LibraryRuleListEntry,
  LibraryRunbookEntry,
} from '../claude/tools/contract';
import type { LibraryMcpServerEntry } from '../claude/tools/libraryMcp';
import { agentRolesOf, attachedItems, loadLibrary, sortedByName } from '../library/agentLibrary';
import type { ItemKind, Library } from '../library/agentLibrary';
import { findAgent, findAgentList, findAllAgents } from '../library/agents';
import { LibraryError } from '../library/errors';
import { findRule, findRuleAgents, findRuleList } from '../library/rules';
import { findRunbook, findRunbookAgents, findRunbookList } from '../library/runbooks';
import { findMcpServers, listMcpServers } from '../mcp/servers';
import { grantedHubTools } from '../org/reach';
import { findAllProjects } from '../projects/projects';
import { stillGranted } from './hubGrant';

/*
 * The hub operations behind read_agent, read_role, read_rule, read_runbook and list_projects
 * (claude/tools/readAgent.ts, readRole.ts, readRule.ts, readRunbook.ts, listProjects.ts), bound to
 * the calling session's user and agent, and reading that user's library only, through the library
 * and projects modules' own reads (library/agents.ts, rules.ts, runbooks.ts, projects/projects.ts). Each tool is granted by attaching it to the agent (org/reach.ts grantedHubTools),
 * and every call checks the grant again (hubGrant.ts), so taking it off the agent refuses the next
 * call of a session already running. They change nothing.
 *
 * Which rules and runbooks an agent gets, and which agents get a rule or a runbook, are answered by
 * the resolver the Library pages use (library/agentLibrary.ts), never worked out again here, and
 * so are the roles an agent holds or an item carries. A rule or runbook names the project it
 * belongs to, if any; an agent's own lists hold global items only, since a project item is never
 * attached and reaches the agent's sessions in its project by itself. An item that is not the caller's user's
 * answers the same as one that does not exist.
 */

type ReadKind = 'agent' | 'role' | 'rule' | 'runbook';

const notFound = (kind: ReadKind, id: number): HubToolError =>
  new HubToolError(`No such ${kind}: ${id}. Call read_${kind} with no id to see the ${kind}s.`);

// The library's own refusal for a row that is missing or someone else's, in the tool's words.
const orMissing = async <T>(kind: ReadKind, id: number, read: Promise<T>): Promise<T> => {
  try {
    return await read;
  } catch (error) {
    throw error instanceof LibraryError && error.kind === 'notFound' ? notFound(kind, id) : error;
  }
};

// By name ignoring case, then id: the order the Library pages list in.
const refs = (items: Array<{ id: number; name: string }>): Array<LibraryRef> =>
  sortedByName(items).map(({ id, name }) => ({ id, name }));

// The library's roles among these ids, by name then id.
const rolesAmong = (library: Library, roleIds: Array<number>): Array<LibraryRef> =>
  refs(agentRolesOf(library, roleIds));

const agentOf = async (userId: number, agentId: number): Promise<LibraryAgentEntry> => {
  const agent = await orMissing('agent', agentId, findAgent(userId, agentId));
  const [library, hubTools, projects, mcpServers] = await Promise.all([
    loadLibrary(userId),
    grantedHubTools(userId, agentId, null),
    findAllProjects(userId),
    findMcpServers(userId, agent.mcpServerIds),
  ]);
  const gets = (kind: ItemKind): Array<LibraryRef> => refs(attachedItems(library, agent, kind));
  // the library's items among these ids, by name then id
  const among = (
    items: Array<{ id: number; name: string }>,
    ids: Array<number>,
  ): Array<LibraryRef> => refs(items.filter(({ id }) => ids.includes(id)));
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    definition: agent.definition,
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    tools: agent.tools,
    hubTools,
    rules: gets('rule'),
    runbooks: gets('runbook'),
    handRules: among(library.rules, agent.ruleIds),
    handRunbooks: among(library.runbooks, agent.runbookIds),
    excludedRules: among(library.rules, agent.excludedRuleIds),
    excludedRunbooks: among(library.runbooks, agent.excludedRunbookIds),
    projects: among(projects, agent.projectIds),
    groupProjects: among(
      projects,
      agent.groupProjects.map(({ projectId }) => projectId),
    ),
    mcpServers: refs(mcpServers),
    roles: rolesAmong(library, agent.roleIds),
    defaultWatch: agent.defaultWatch,
    boardScope: agent.boardScope,
    boardGrants: agent.boardGrants,
  };
};

// The user's projects by id, for naming the project a rule or runbook belongs to.
const projectRefs = async (userId: number): Promise<Map<number, LibraryRef>> =>
  new Map((await findAllProjects(userId)).map(({ id, name }) => [id, { id, name }]));

const projectOf = (
  projects: Map<number, LibraryRef>,
  projectId: number | null,
): LibraryRef | null =>
  projectId === null
    ? null
    : (projects.get(projectId) ?? { id: projectId, name: `project ${projectId}` });

const ruleOf = async (userId: number, ruleId: number): Promise<LibraryRuleEntry> => {
  const [rule, agents, library, projects] = await orMissing(
    'rule',
    ruleId,
    Promise.all([
      findRule(userId, ruleId),
      findRuleAgents(userId, ruleId),
      loadLibrary(userId),
      projectRefs(userId),
    ]),
  );
  return {
    id: rule.id,
    name: rule.name,
    project: projectOf(projects, rule.projectId),
    description: rule.description,
    trigger: rule.trigger,
    content: rule.content,
    agents: refs(agents),
    roles: rolesAmong(library, rule.roleIds),
  };
};

const runbookOf = async (userId: number, runbookId: number): Promise<LibraryRunbookEntry> => {
  const [runbook, agents, library, projects] = await orMissing(
    'runbook',
    runbookId,
    Promise.all([
      findRunbook(userId, runbookId),
      findRunbookAgents(userId, runbookId),
      loadLibrary(userId),
      projectRefs(userId),
    ]),
  );
  return {
    id: runbook.id,
    name: runbook.name,
    project: projectOf(projects, runbook.projectId),
    description: runbook.description,
    content: runbook.content,
    agents: refs(agents),
    roles: rolesAmong(library, runbook.roleIds),
  };
};

// Every role of the user's with who holds it and what it carries, by name then id.
const rolesOf = async (userId: number): Promise<Array<LibraryRoleEntry>> => {
  const [library, agents] = await Promise.all([loadLibrary(userId), findAllAgents(userId)]);
  const holding = (
    roleId: number,
    items: Array<{ id: number; name: string; roleIds: Array<number> }>,
  ): Array<LibraryRef> => refs(items.filter((item) => item.roleIds.includes(roleId)));
  return library.roles.map(({ id, name }) => ({
    id,
    name,
    agents: holding(id, agents),
    rules: holding(id, library.rules),
    runbooks: holding(id, library.runbooks),
  }));
};

const roleOf = async (userId: number, roleId: number): Promise<LibraryRoleEntry> => {
  const role = (await rolesOf(userId)).find(({ id }) => id === roleId);
  if (role === undefined) throw notFound('role', roleId);
  return role;
};

type LibraryCaller = HubCaller & { agentId: number };
type LibraryHubOps = Pick<
  HubOps,
  | 'libraryAgents'
  | 'libraryAgent'
  | 'libraryRules'
  | 'libraryRule'
  | 'libraryRunbooks'
  | 'libraryRunbook'
  | 'libraryRoles'
  | 'libraryRole'
  | 'libraryProjects'
  | 'libraryMcpServers'
>;

export const libraryOps = (caller: LibraryCaller): LibraryHubOps => ({
  libraryAgents: async (): Promise<Array<LibraryListEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_agent');
    return sortedByName(await findAgentList(caller.userId));
  },
  libraryAgent: async (agentId) => {
    await stillGranted(caller, 'mcp__hub__read_agent');
    return agentOf(caller.userId, agentId);
  },
  libraryRules: async (): Promise<Array<LibraryRuleListEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_rule');
    const [rules, projects] = await Promise.all([
      findRuleList(caller.userId),
      projectRefs(caller.userId),
    ]);
    return sortedByName(rules).map(({ projectId, ...rule }) => ({
      ...rule,
      project: projectOf(projects, projectId),
    }));
  },
  libraryRule: async (ruleId) => {
    await stillGranted(caller, 'mcp__hub__read_rule');
    return ruleOf(caller.userId, ruleId);
  },
  libraryRunbooks: async (): Promise<Array<LibraryItemListEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_runbook');
    const [runbooks, projects] = await Promise.all([
      findRunbookList(caller.userId),
      projectRefs(caller.userId),
    ]);
    return sortedByName(runbooks).map(({ projectId, ...runbook }) => ({
      ...runbook,
      project: projectOf(projects, projectId),
    }));
  },
  libraryRunbook: async (runbookId) => {
    await stillGranted(caller, 'mcp__hub__read_runbook');
    return runbookOf(caller.userId, runbookId);
  },
  libraryRoles: async (): Promise<Array<LibraryRoleListEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_role');
    return (await rolesOf(caller.userId)).map(({ id, name, agents, rules, runbooks }) => ({
      id,
      name,
      agents: agents.length,
      rules: rules.length,
      runbooks: runbooks.length,
    }));
  },
  libraryRole: async (roleId) => {
    await stillGranted(caller, 'mcp__hub__read_role');
    return roleOf(caller.userId, roleId);
  },
  libraryMcpServers: async (): Promise<Array<LibraryMcpServerEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_tools');
    return (await listMcpServers(caller.userId)).map(({ id, name, url, testResult }) => ({
      id,
      name,
      url,
      toolNames: testResult?.ok === true ? testResult.tools.map((tool) => tool.name) : [],
    }));
  },
  libraryProjects: async (): Promise<Array<LibraryProjectEntry>> => {
    await stillGranted(caller, 'mcp__hub__list_projects');
    return sortedByName(await findAllProjects(caller.userId)).map(
      ({ id, name, description, status, failure, githubUrl, workspacePath }) => ({
        id,
        name,
        description,
        status,
        failure,
        githubUrl,
        workspacePath,
      }),
    );
  },
});
