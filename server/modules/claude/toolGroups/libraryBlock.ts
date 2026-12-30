import type { ToolBlock } from './toolBlocks';

export const WRITE_TOOLS = [
  'write_agent',
  'write_rule',
  'write_runbook',
  'write_role',
  'write_project',
  'write_org',
] as const;
const WRITE_ITEM_TOOLS = [
  'write_agent',
  'write_rule',
  'write_runbook',
  'write_role',
  'write_project',
] as const;
const WRITE_NEW_ITEM_TOOLS = ['write_agent', 'write_rule', 'write_runbook', 'write_role'] as const;
const WRITE_LIST_TOOLS = ['write_agent', 'write_rule', 'write_runbook'] as const;
export const DELETE_TOOLS = [
  'delete_agent',
  'delete_rule',
  'delete_runbook',
  'delete_role',
] as const;
const CHANGE_TOOLS = [
  'list_library_changes',
  'read_library_change',
  'withdraw_library_change',
] as const;

const FILING = `It changes nothing now; the answer is "Submitted as change N for the owner's approval" and says the change is held: it stays out of the owner's Inbox, and out of their reach, until an agent holding release_library_change releases it. Refused at once: an id that is not the owner's. An approved change to an agent's definition, an ALWAYS rule, a runbook's one-line description or the org chart's lines reaches a session with the next message it is sent; no other applied change does. The decision, approved or rejected, is sent as a message to every session that wrote to the change (a session handed off to a successor is reached at the successor; a retired one is not), and starts it when it is idle. While the owner has paused that session (Pause all, Pause or Stop), the message waits and is delivered when it is resumed. A change sent back for rewriting can be written to only by those authors.`;

const WAITING_CHANGE = `When the item already has a change waiting, what happens depends on who wrote it.

From your own job, your write is a revision. Your own job is you, an earlier call of yours, an agent you dispatched or that dispatched you, an agent dispatched by the same agent session as you, or a session that took over from yours. A revision replaces the waiting change. The answer says which change it replaced and names the other agents whose text on it is gone, and they are told by a hub message.

A revision is built from what you give alone, over the item as it is now. Whatever the replaced change set that you do not give is gone, so give all you want. The exception is edits: on a revision they start from your own waiting change's text, which the item's Version you read still fits. The new change then holds that edit and yours, and the answer says so. A whole text replaces your waiting change, and the answer warns that its edit is gone unless the new text includes it.

What unrelated agents added to the waiting change stays on a revision. A revision that does not merge with their edits is refused, and the waiting change goes back to its authors to be written again.

From an unrelated agent, your write is merged into that card. The answer says so and names the agents who wrote to it, and your reason is added beside theirs. It never undoes what the card already asks for.

A change that changes nothing is refused.

If the item changes before the owner decides, the change is reapplied onto it, and it applies when that is clean. When it is not clean, the hub sends it back to you in a message to write again, and your write lands on the same change.

read_library_change shows a waiting change (by kind and itemId; a waiting org chart change only by its changeId). A write to that item replaces or merges into it.`;

const CLASH = `A merge clashes when the same field, or the same lines of a text, is changed to something different: the call is then refused, nothing changes, and the answer gives the waiting version of the clashing fields. Call again with onPending set to that change's number and the fields you want: they replace its values and the rest of the card stays (a write with onPending is always merged, never a revision); onPending is refused when that change is not waiting for this item.`;

const FIELDS = `A field left out keeps the item's value (for a new item, its default); a list given replaces the whole list and an empty one clears it. So give only the fields you change, and every entry of a list you change.`;

const EDIT_CONTRACT = `edits change part of a text instead of replacing it whole, and are refused together with the whole text. oldText is matched literally, character for character, and replaced by newText (empty deletes it); replaceAll true replaces every occurrence, otherwise oldText must occur exactly once. Edits apply in order, each to the result of the one before. One that matches nowhere, or more than once without replaceAll, refuses the whole call, naming its position (from 0) and the match count, and changes nothing.`;

const EDITS = `edits take an agent's definition, or a rule's or runbook's content, with its Version, and start from the text at that Version; the owner still sees the whole resulting text. The Version comes from read_agent, read_rule or read_runbook, or, with onPending, from read_library_change, whose edits then start from that change's proposed text. A text that changed since that Version refuses the call, naming both versions: read it again.`;

const NEW_ITEM = `A new item is matched by its name: two agents proposing the same new name write to one card, or the later replaces the earlier when they are the same job. A new item's id comes in the approval message.`;

const ROLES = `An agent gets every rule and runbook that shares a role with it, so a role reaches every agent holding it. read_role shows who holds a role and what it carries.`;

const RULES_AND_RUNBOOKS = `A global rule or runbook with no role reaches no agent until it gets a role or is attached to an agent (its ruleIds or runbookIds). To keep one agent from one its roles give it, propose excludedRuleIds or excludedRunbookIds on that agent with write_agent; a project one cannot be excluded. A rule or runbook can belong to one project (projectId; list_projects lists them; null makes it global): it then reaches every session that runs in that project, whichever agent runs it, and no other session, with no role or attachment; a rule's trigger works as usual inside those sessions. A project one takes no roles (give roleIds [] with projectId when it has some), and no agent can have it in ruleIds, runbookIds or the excluded lists; an existing one becomes a project one only once no agent has it by hand or excludes it (propose that on those agents with write_agent first). Deleting the project deletes its rules and runbooks. Names are unique across global and project ones.`;

const DELETE = `An approved delete is permanent, and the owner sees what it takes away before approving. A delete of an item already waiting for deletion, from you or another agent, is added to that card, and the answer names the agents who wrote to it; a waiting change to the item stays a separate card. If the item changes before the owner decides, the delete still applies; if it is gone, the delete cannot apply and the owner can only dismiss it.`;

const READ_ONLY = `Read-only. Without an id it lists every one of the owner's with its id; with an id it shows that one whole, and an id that is not one of the owner's is refused. A change or a removal is proposed with the write_ or delete_ tool of the same kind.`;

const CHANGE_REQUESTS = `It covers only the requests the write and delete tools file; a git, SSH access or toolchain request is not one (read_library_change and withdraw_library_change refuse it). A request's status is pending (waiting for the owner, or held until released), approved, rejected, replaced (a newer request took its place: yours, or a revision from the same job as you) or withdrawn. A change several agents wrote to is one shared card, and each of them sees it.`;

export const libraryBlock: ToolBlock = {
  id: 'libraryTools',
  version: 9,
  sections: [
    { tools: [...WRITE_TOOLS, ...DELETE_TOOLS], text: FILING },
    { tools: WRITE_TOOLS, text: WAITING_CHANGE },
    { tools: WRITE_ITEM_TOOLS, text: CLASH },
    { tools: WRITE_LIST_TOOLS, text: FIELDS },
    { tools: [...WRITE_LIST_TOOLS, 'update_note'], text: EDIT_CONTRACT },
    { tools: WRITE_LIST_TOOLS, text: EDITS },
    { tools: WRITE_NEW_ITEM_TOOLS, text: NEW_ITEM },
    { tools: WRITE_NEW_ITEM_TOOLS, text: ROLES },
    { tools: ['write_rule', 'write_runbook'], text: RULES_AND_RUNBOOKS },
    { tools: DELETE_TOOLS, text: DELETE },
    {
      tools: ['read_rule', 'read_runbook'],
      text: `Shown whole, it gives its text word for word, its roles and the agents that get it.`,
    },
    { tools: CHANGE_TOOLS, text: CHANGE_REQUESTS },
    { tools: ['read_agent', 'read_role', 'read_rule', 'read_runbook'], text: READ_ONLY },
  ],
};
