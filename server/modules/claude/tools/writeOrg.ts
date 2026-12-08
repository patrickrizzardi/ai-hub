import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { GROUP_NAME_MAX, ORG_EDITS_MAX, orgLineKinds } from '../../../../shared/validation/Org';
import type { HubOps } from './contract';
import { submitChange } from './writeLibrary';

/*
 * write_org: propose changes to the owner's org chart, several edits as one request
 * (docs/org-write-design.md). Nothing changes when it is called: the edits are checked against the
 * chart as it is now, in order, by the Design page's own rules (shared/utils/orgEdits.ts), and a
 * plan they refuse comes back as this call's error, naming the edit; one they accept becomes one
 * Inbox item the owner approves or rejects whole. Granted by attaching it to the agent
 * (shared/validation/Claude.ts attachedHubTools).
 */

export const WRITE_ORG_DESCRIPTION = `Propose changes to the owner's org chart: seats, delegate lines (the source may dispatch the target), consult lines (the two may ask each other questions), lines from the owner (the seat reports to the owner) and groups (a named box the Design view draws round seats). A group is cosmetic: it changes nothing about what any agent is told, its tools, its lines or its permissions, and a seat is in at most one group. One call is one request carrying up to ${ORG_EDITS_MAX} edits in order; the owner approves or rejects it whole, and an approved request applies every edit or none. Name every seat by its agent's id (read_agent and view_org show them), a seat you add earlier in the same request included, and add a seat before any line to it. A line is never moved in place: to move or redirect one, remove it and add the new one in the same request. Name a group by its name (case does not matter, 1 to ${GROUP_NAME_MAX} characters, unique); a group added earlier in the same request can be assigned to, and assigning a seat to a group moves it out of its old one. view_org does not list groups: a refusal for an unknown group names the groups there are. Removing a group leaves its seats ungrouped. A new line starts with the back brief off and the closing checklist on; those switches, seat positions and caps are the owner's to set, not yours. The edits are checked now against the chart as it is, by the same rules the owner's editor uses (no line back up a chain, no loop, a leader above the seat it leads, no duplicate line, no line from or to an agent with no seat, no duplicate group name, nothing removed that is not there, nothing that changes nothing); a refusal names the edit and says what to change, and nothing reaches the owner. Nothing changes when you call it: the call returns at once, saying "Submitted as change N for the owner's approval", and you will get a message with the decision later. There is one org request waiting at a time. When the one waiting holds edits from your own job (you, an earlier call of yours, an agent you dispatched or that dispatched you, an agent dispatched by the same agent session as you, or a session that took over from yours), your call is a revision: it replaces those edits (the answer names the replaced request and the agents, other than you, whose edits on it are gone), and the edits other, unrelated agents made to it stay, applied after yours. From an unrelated agent only, your edits join the one waiting (the answer says so) and apply after the edits it holds; an edit it already holds is skipped, and a refusal names the edit and shows the edits it holds. If the chart changes before the owner decides, the edits are replayed over the chart as it is then and apply when each still works; when one no longer does, the hub sends the request back to you in a message to write again, and your write lands on the same request. Refused while 25 of the changes waiting are ones you wrote to. To see or withdraw a request while it waits, use list_library_changes, read_library_change and withdraw_library_change. An approved request reaches the running sessions of the agents it touches with the next message each is sent, hub tools included; no new session is needed.`;

const agentId = z.number().int().positive();
const kind = z.enum(orgLineKinds);
const groupName = z
  .string()
  .trim()
  .min(1)
  .max(GROUP_NAME_MAX)
  .describe(`A group's name, 1 to ${GROUP_NAME_MAX} characters; case does not matter`);

const edit = z.discriminatedUnion('op', [
  z.object({ op: z.literal('addSeat'), agentId }).describe('Place the agent in the chart'),
  z
    .object({ op: z.literal('removeSeat'), agentId })
    .describe('Take the agent out of the chart, with every line to or from it'),
  z
    .object({ op: z.literal('addLine'), from: agentId, to: agentId, kind })
    .describe('Draw a line between two seated agents'),
  z
    .object({ op: z.literal('removeLine'), from: agentId, to: agentId, kind })
    .describe('Remove a line; a consult line may be named in either direction'),
  z
    .object({
      op: z.literal('changeLineKind'),
      from: agentId,
      to: agentId,
      kind,
      newKind: kind,
    })
    .describe("Change a line's kind, keeping its ends"),
  z
    .object({ op: z.literal('addOwnerLine'), agentId })
    .describe('Draw a line from the owner to the seat: it reports to the owner'),
  z
    .object({ op: z.literal('removeOwnerLine'), agentId })
    .describe('Remove the line from the owner'),
  z
    .object({ op: z.literal('addGroup'), name: groupName })
    .describe('Add an empty group; the name must not be taken by another group'),
  z
    .object({ op: z.literal('renameGroup'), name: groupName, newName: groupName })
    .describe('Rename the group named `name` to `newName`'),
  z
    .object({ op: z.literal('removeGroup'), name: groupName })
    .describe('Remove the group; its seats are left in no group'),
  z
    .object({
      op: z.literal('assignSeatsToGroup'),
      agentIds: z
        .array(agentId)
        .min(1)
        .describe('The agents whose seats to assign, each once; every one needs a seat'),
      group: groupName
        .nullable()
        .describe(
          'The group to put the seats in (it must exist), or null to take them out of any group',
        ),
    })
    .describe('Put seats in a group, moving them out of any other, or in none with group null'),
]);

const orgInput = {
  reason: z
    .string()
    .min(1)
    .describe(
      'Why you propose these changes, up to 2000 characters; the owner reads it beside them',
    ),
  edits: z.array(edit).min(1).max(ORG_EDITS_MAX).describe('The edits, in the order they apply'),
};

export const writeOrgTool = (ops: HubOps): ReturnType<typeof tool<typeof orgInput>> =>
  tool('write_org', WRITE_ORG_DESCRIPTION, orgInput, async ({ reason, edits }) =>
    submitChange(ops, { kind: 'org', targetId: null, reason, fields: { edits } }),
  );
