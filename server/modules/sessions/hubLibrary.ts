import { isHubTool } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import type {
  HubCaller,
  HubOps,
  LibraryAgentEntry,
  LibraryListEntry,
  LibraryRef,
  LibraryRuleEntry,
  LibraryRuleListEntry,
  LibraryRunbookEntry,
} from '../claude/tools/contract';
import { attachedItems, loadLibrary, sortedByName } from '../library/agentLibrary';
import type { ItemKind } from '../library/agentLibrary';
import { findAgent, findAgentList } from '../library/agents';
import { LibraryError } from '../library/errors';
import { findRule, findRuleAgents, findRuleList } from '../library/rules';
import { findRunbook, findRunbookAgents, findRunbookList } from '../library/runbooks';
import { grantedHubTools } from '../org/reach';
import { findAllProjects } from '../projects/projects';
import { stillGranted } from './hubGrant';

/*
 * The hub operations behind read_agent, read_rule and read_runbook (claude/tools/readAgent.ts,
 * readRule.ts, readRunbook.ts), bound to the calling session's user and agent, and reading that
 * user's library only, through the library module's own reads (library/agents.ts, rules.ts,
 * runbooks.ts). Each tool is granted by attaching it to the agent (org/reach.ts grantedHubTools),
 * and every call checks the grant again (hubGrant.ts), so taking it off the agent refuses the next
 * call of a session already running. They change nothing.
 *
 * Which rules and runbooks an agent gets, and which agents get a rule or a runbook, are answered by
 * the resolver the Library pages use (library/agentLibrary.ts), never worked out again here. An
 * item that is not the caller's user's answers the same as one that does not exist.
 */

const notFound = (kind: 'agent' | 'rule' | 'runbook', id: number): HubToolError =>
  new HubToolError(`No such ${kind}: ${id}. Call read_${kind} with no id to see the ${kind}s.`);

// The library's own refusal for a row that is missing or someone else's, in the tool's words.
const orMissing = async <T>(
  kind: 'agent' | 'rule' | 'runbook',
  id: number,
  read: Promise<T>,
): Promise<T> => {
  try {
    return await read;
  } catch (error) {
    throw error instanceof LibraryError && error.kind === 'notFound' ? notFound(kind, id) : error;
  }
};

// By name ignoring case, then id: the order the Library pages list in.
const refs = (items: Array<{ id: number; name: string }>): Array<LibraryRef> =>
  sortedByName(items).map(({ id, name }) => ({ id, name }));

const agentOf = async (userId: number, agentId: number): Promise<LibraryAgentEntry> => {
  const agent = await orMissing('agent', agentId, findAgent(userId, agentId));
  const [library, hubTools, projects] = await Promise.all([
    loadLibrary(userId),
    grantedHubTools(userId, agentId),
    findAllProjects(userId),
  ]);
  const gets = (kind: ItemKind): Array<LibraryRef> => refs(attachedItems(library, agent, kind));
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    definition: agent.definition,
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    tools: agent.tools.filter((name) => !isHubTool(name)),
    hubTools,
    rules: gets('rule'),
    runbooks: gets('runbook'),
    projects: projects.filter(({ id }) => agent.projectIds.includes(id)).map(({ name }) => name),
  };
};

const ruleOf = async (userId: number, ruleId: number): Promise<LibraryRuleEntry> => {
  const [rule, agents] = await orMissing(
    'rule',
    ruleId,
    Promise.all([findRule(userId, ruleId), findRuleAgents(userId, ruleId)]),
  );
  return {
    id: rule.id,
    name: rule.name,
    description: rule.description,
    trigger: rule.trigger,
    content: rule.content,
    agents: refs(agents),
  };
};

const runbookOf = async (userId: number, runbookId: number): Promise<LibraryRunbookEntry> => {
  const [runbook, agents] = await orMissing(
    'runbook',
    runbookId,
    Promise.all([findRunbook(userId, runbookId), findRunbookAgents(userId, runbookId)]),
  );
  return {
    id: runbook.id,
    name: runbook.name,
    description: runbook.description,
    content: runbook.content,
    agents: refs(agents),
  };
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
    return sortedByName(await findRuleList(caller.userId));
  },
  libraryRule: async (ruleId) => {
    await stillGranted(caller, 'mcp__hub__read_rule');
    return ruleOf(caller.userId, ruleId);
  },
  libraryRunbooks: async (): Promise<Array<LibraryListEntry>> => {
    await stillGranted(caller, 'mcp__hub__read_runbook');
    return sortedByName(await findRunbookList(caller.userId));
  },
  libraryRunbook: async (runbookId) => {
    await stillGranted(caller, 'mcp__hub__read_runbook');
    return runbookOf(caller.userId, runbookId);
  },
});
