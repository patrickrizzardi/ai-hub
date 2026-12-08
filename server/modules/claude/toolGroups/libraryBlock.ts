/*
 * The library group's shared text (tool picker category library: the tools that propose changes to
 * the owner's agents, rules, runbooks, roles, projects and org chart, and list, read and withdraw
 * those requests), said once here and not in each tool's description (tools/writeLibrary.ts,
 * writeOrg.ts, deleteLibrary.ts, libraryChanges.ts). Every section's `tools` list says which tools
 * the sentences are true of, and keys the section (toolBlocks.ts). A tool keeps the limits that are
 * its own. FILING says in one clause that the owner decides later and the decision arrives as a hub
 * message, so item 2 is met for these tools; the cross-group owner-approval block, once it exists
 * (ssh_access_request and toolchain_request say the same), takes that clause over.
 */
import type { ToolBlock } from './toolBlocks';

const WRITE_TOOLS = [
  'write_agent',
  'write_rule',
  'write_runbook',
  'write_role',
  'write_project',
  'write_org',
] as const;
// every write tool but write_org, which has no onPending and no per-field merge
const WRITE_ITEM_TOOLS = [
  'write_agent',
  'write_rule',
  'write_runbook',
  'write_role',
  'write_project',
] as const;
// the write tools that take a field list and may create an item with an id
const WRITE_NEW_ITEM_TOOLS = ['write_agent', 'write_rule', 'write_runbook', 'write_role'] as const;
// the write tools whose fields include lists (a role's one field, its name, has none)
const WRITE_LIST_TOOLS = ['write_agent', 'write_rule', 'write_runbook'] as const;
const DELETE_TOOLS = ['delete_agent', 'delete_rule', 'delete_runbook', 'delete_role'] as const;
const CHANGE_TOOLS = [
  'list_library_changes',
  'read_library_change',
  'withdraw_library_change',
] as const;

// The paragraphs read "Each of <tools>: It ..." in the prompt, so each begins as a sentence about
// one tool.
const FILING = `It files a request for the owner and changes nothing now; the answer is "Submitted as change N for the owner's approval". Refused at once: an id that is not the owner's, and 25 pending changes you wrote to (git, SSH access and toolchain requests count). The owner decides later, from the Inbox; the decision reaches you as a hub message after this call has returned. An approved change to an agent's definition, an ALWAYS rule, a runbook's one-line description or the org chart's lines reaches a running session with the next message it is sent; nothing else is sent to it. A change sent back to its authors to be written again can be written to only by them.`;

const WAITING_CHANGE = `When the item already has a change waiting, it depends on who wrote it. From your own job (you, an earlier call of yours, an agent you dispatched or that dispatched you, an agent dispatched by the same agent session as you, or a session that took over from yours), yours is a revision: it replaces that change, the answer says which one and names the other agents whose text on it is gone, and they are told by a hub message. A revision is built from what you give alone, over the item as it is now: whatever the replaced change set that you do not give is gone, so give all you want. What unrelated agents added to the waiting change stays on a revision; a revision that does not merge with their edits is refused, and the waiting change goes back to its authors to be written again. From an unrelated agent, yours is merged into that card (the answer says so and names the agents who wrote to it) and your reason is added beside theirs; it never undoes what the card already asks for. A change that changes nothing is refused. If the item changes before the owner decides, the change is reapplied onto it and applies when that is clean; when it is not, the hub sends it back to you in a message to write again, and your write lands on the same change. Before you write to an item that has a change waiting, read it with read_library_change (by kind and itemId; a waiting org chart change only by its changeId): yours replaces or merges into it.`;

const CLASH = `A merge clashes when the same field, or the same lines of a text, is changed to something different: the call is then refused, nothing changes, and the answer gives the waiting version of the clashing fields. Call again with onPending set to that change's number and the fields you want: they replace its values and the rest of the card stays (a write with onPending is always merged, never a revision).`;

const FIELDS = `A field left out keeps the item's value (for a new item, its default); a list given replaces the whole list and an empty one clears it. So give only the fields you change, and every entry of a list you change.`;

const NEW_ITEM = `A new item is matched by its name: two agents proposing the same new name write to one card, or the later replaces the earlier when they are the same job. A new item's id comes in the approval message.`;

const ROLES = `An agent gets every rule and runbook that shares a role with it, so a role reaches every agent holding it. read_role shows who holds a role and what it carries.`;

const RULES_AND_RUNBOOKS = `A global rule or runbook with no role reaches no agent until it gets a role or is attached to an agent (its ruleIds or runbookIds). To keep one agent from one its roles give it, propose excludedRuleIds or excludedRunbookIds on that agent with write_agent; a project one cannot be excluded. A rule or runbook can belong to one project (projectId; list_projects lists them): it then reaches every session that runs in that project, whichever agent runs it, and no other session, with no role or attachment; a rule's trigger works as usual inside those sessions. A project one takes no roles (give roleIds [] with projectId when it has some), and no agent can have it in ruleIds, runbookIds or the excluded lists; an existing one becomes a project one only once no agent has it by hand or excludes it (propose that on those agents with write_agent first). Deleting the project deletes its rules and runbooks. Names are unique across global and project ones.`;

const DELETE = `An approved delete is permanent, and the owner sees what it takes away before approving. A delete of an item already waiting for deletion, from you or another agent, is added to that card (the answer says so and names the agents who wrote to it); a waiting change to the item stays a separate card. If the item changes before the owner decides, the delete still applies; if it is gone, the delete cannot apply and the owner can only dismiss it.`;

const CHANGE_REQUESTS = `It covers only the requests the write and delete tools file; a git, SSH access or toolchain request is not one (read_library_change and withdraw_library_change refuse it). A request's status is pending (waiting for the owner), approved, rejected, replaced (a newer request took its place: yours, or a revision from the same job as you) or withdrawn. A change several agents wrote to is one shared card, and each of them sees it.`;

export const libraryBlock: ToolBlock = {
  id: 'libraryTools',
  version: 1,
  sections: [
    { tools: [...WRITE_TOOLS, ...DELETE_TOOLS], text: FILING },
    { tools: WRITE_TOOLS, text: WAITING_CHANGE },
    { tools: WRITE_ITEM_TOOLS, text: CLASH },
    { tools: WRITE_LIST_TOOLS, text: FIELDS },
    { tools: WRITE_NEW_ITEM_TOOLS, text: NEW_ITEM },
    { tools: WRITE_NEW_ITEM_TOOLS, text: ROLES },
    { tools: ['write_rule', 'write_runbook'], text: RULES_AND_RUNBOOKS },
    { tools: DELETE_TOOLS, text: DELETE },
    { tools: CHANGE_TOOLS, text: CHANGE_REQUESTS },
  ],
};
