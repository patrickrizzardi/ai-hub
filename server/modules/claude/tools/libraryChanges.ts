import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  itemChangeKinds,
  libraryChangeListStatuses,
} from '../../../../shared/validation/LibraryChange';
import type {
  ChangeTarget,
  ItemChangeKind,
  LibraryChangeDetail,
  LibraryChangeEntry,
} from '../../../../shared/validation/LibraryChange';
import { HubToolError, failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * list_library_changes, read_library_change and withdraw_library_change: the Library change
 * requests write_agent, write_rule, write_runbook, write_role, write_project, write_org and the
 * delete tools file for the owner's Inbox. The list and the withdrawal cover only requests of the
 * calling agent (library/ownChanges.ts); the read also covers any request still pending, whoever
 * wrote it, by number or by item, so an agent sees a waiting change before a write replaces or
 * merges into it. Nothing else of the owner's is shown. Withdrawing sets the request to withdrawn, which the Inbox lists as
 * decided and no longer offers for approval. An agent has them while it holds a write or delete
 * tool (shared/validation/Claude.ts libraryChangeHubTools); no tool list names them.
 */

const FILED_BY_THE_WRITE_TOOLS =
  'the requests your write_agent, write_rule, write_runbook, write_role, write_project, write_org and delete_* calls filed for the owner';

export const LIST_LIBRARY_CHANGES_DESCRIPTION = `List your own Library change requests: ${FILED_BY_THE_WRITE_TOOLS}. Each line gives its change number, what it is (kind, create, update or delete, and the item's name and id), its status, when you filed it, the owner's note once decided, and which change replaced it. Status is pending (waiting for the owner; the default), approved, rejected, replaced (a newer request took its place: yours, or a revision from the same job as you) or withdrawn. A change on an item several agents proposed to is one shared card: it is listed for each of them, with how many others wrote to it, and when the hub sent it back to be written again because the item changed under it. Pass status "decided" for the ones already decided, or "all". Newest first, at most 50; the answer says when older ones were left out. Only requests you wrote to are listed, never another agent's or a git or SSH access request; to read another agent's waiting change use read_library_change. Read-only: it changes nothing. To read one whole use read_library_change, to cancel a pending one use withdraw_library_change.`;

export const READ_LIBRARY_CHANGE_DESCRIPTION = `Read a Library change request whole, by its changeId, or every change now waiting for one item by kind and itemId. A write to an item with a change waiting replaces or merges into that change, so read it first. You see what it is, its status, when it was filed, the reason, the fields it changes, the owner's note and any apply error, and the proposed fields word for word as the owner sees them. It also lists every agent that wrote to it with each one's reason, and says when the hub sent it back to be written again because the item changed under it: write the item again with the write tool and your write lands on the same change. A change still pending can be read whoever wrote it; a decided one (approved, rejected, replaced or withdrawn) only by an agent that wrote to it. By item, an update and a delete of it are separate changes and both are shown; when none is waiting, the answer says so. A new item has no id yet: read its change by changeId. Refused, with the reason, for a changeId that does not exist, that is a decided change another agent wrote, or that is a git, SSH access or toolchain request; also when you give both or neither of changeId and kind with itemId. Read-only: it changes nothing. To cancel your own pending change use withdraw_library_change.`;

export const WITHDRAW_LIBRARY_CHANGE_DESCRIPTION = `Withdraw one of your own Library change requests that is still pending, by its changeId (list_library_changes shows them). It then shows in the owner's Inbox as withdrawn and can no longer be approved; the item is not touched, and you may propose again. A change that also holds another agent's work cannot be withdrawn (it would erase theirs): write the item again with onPending set to its number and the fields as you want them. Nothing is asked of the owner and no hub message follows. Refused, with the reason, for a changeId that does not exist, that you did not write to, that is a git or SSH access request, or that is no longer pending (already approved, rejected, replaced or withdrawn: the answer says which). Withdrawing is permanent: to put the change back, propose it again.`;

const changeIdInput = {
  changeId: z
    .number()
    .int()
    .positive()
    .describe(
      'The number of your change request, as the write tool or list_library_changes gave it',
    ),
};

const readInput = {
  changeId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The number of the change, as the write tool or list_library_changes gave it; leave out when you give kind and itemId',
    ),
  kind: z
    .enum(itemChangeKinds)
    .optional()
    .describe('The kind of item whose waiting changes to read; give it with itemId'),
  itemId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The id of that item, as read_agent, read_rule, read_runbook, read_role or list_projects shows it; give it with kind',
    ),
};

const listInput = {
  status: z
    .enum(libraryChangeListStatuses)
    .optional()
    .describe(
      'pending (waiting for the owner), decided (approved, rejected, replaced or withdrawn) or all; leave out for pending',
    ),
};

const whatOf = ({ kind, operation, targetName, targetId }: LibraryChangeEntry): string =>
  `${kind} ${operation} "${escapePromptText(targetName)}"${targetId === null ? '' : ` (id ${targetId})`}`;

const statusOf = ({ status, replacedById, decidedAt }: LibraryChangeEntry): string => {
  if (status === 'pending') return 'pending';
  const when = decidedAt === null ? '' : ` at ${decidedAt}`;
  return status === 'replaced'
    ? `replaced by change ${replacedById ?? '?'}${when}`
    : `${status}${when}`;
};

const noteOf = ({ decisionNote }: LibraryChangeEntry): string =>
  decisionNote === null || decisionNote === '' ? '' : ` Note: ${decisionNote}`;

const sharedOf = ({ authors, clash }: LibraryChangeEntry): string => {
  const others = new Set(authors.map(({ agentId }) => agentId)).size - 1;
  const shared = others > 0 ? ` Shared with ${others} other agent${others === 1 ? '' : 's'}.` : '';
  return `${shared}${clash === null ? '' : ' Sent back to be written again.'}`;
};

const lineOf = (entry: LibraryChangeEntry): string =>
  `- change ${entry.id}: ${whatOf(entry)}; ${statusOf(entry)}; filed ${entry.createdAt}.${sharedOf(entry)}${noteOf(entry)}`;

const detailText = (change: LibraryChangeDetail): string =>
  [
    `Change ${change.id}: ${whatOf(change)}`,
    `Status: ${statusOf(change)}`,
    ...(change.status === 'pending' && change.clash !== null
      ? [
          change.clash.redoable
            ? `Sent back to be written again: ${escapePromptText(change.clash.text)}\nWrite the item again with its write tool and your write lands on this change.`
            : `Cannot be applied and nobody can redo it: ${escapePromptText(change.clash.text)} The owner can only dismiss it.`,
        ]
      : []),
    `Filed: ${change.createdAt}`,
    ...(change.authors.length <= 1
      ? [`Reason: ${escapePromptText(change.reason)}`]
      : [
          'Written by:',
          ...change.authors.map(
            ({ agentName, reason }) =>
              `- ${escapePromptText(agentName ?? 'a deleted agent')}: ${escapePromptText(reason)}`,
          ),
        ]),
    `Changed fields: ${change.changedFields.length === 0 ? 'none' : change.changedFields.join(', ')}`,
    ...(change.decisionNote === null || change.decisionNote === ''
      ? []
      : [`Owner's note: ${change.decisionNote}`]),
    ...(change.applyError === null ? [] : [`Apply error: ${change.applyError}`]),
    change.operation === 'delete'
      ? `The item as it was when you proposed deleting it:\n${JSON.stringify(change.proposed, null, 2)}`
      : `Proposed fields:\n${JSON.stringify(change.proposed, null, 2)}`,
  ].join('\n');

export const listLibraryChangesTool = (ops: HubOps): ReturnType<typeof tool<typeof listInput>> =>
  tool(
    'list_library_changes',
    LIST_LIBRARY_CHANGES_DESCRIPTION,
    listInput,
    async ({ status }): Promise<ToolText> => {
      const shown = status ?? 'pending';
      try {
        const { entries, more } = await ops.listLibraryChanges(shown);
        if (entries.length === 0) return toolText(`You have no ${shown} Library change requests.`);
        return toolText(
          [
            `Your ${shown} Library change requests, newest first:`,
            ...entries.map(lineOf),
            ...(more ? ['Older ones are not shown.'] : []),
          ].join('\n'),
        );
      } catch (error) {
        return failure('Could not list your changes', error);
      }
    },
  );

// What to read: a change by number, or the changes waiting for an item; exactly one of the two.
const targetOf = ({
  changeId,
  kind,
  itemId,
}: {
  changeId?: number | undefined;
  kind?: ItemChangeKind | undefined;
  itemId?: number | undefined;
}): ChangeTarget | null => {
  if (changeId !== undefined && kind === undefined && itemId === undefined) return { changeId };
  if (changeId === undefined && kind !== undefined && itemId !== undefined) {
    return { kind, itemId };
  }
  return null;
};

export const readLibraryChangeTool = (ops: HubOps): ReturnType<typeof tool<typeof readInput>> =>
  tool(
    'read_library_change',
    READ_LIBRARY_CHANGE_DESCRIPTION,
    readInput,
    async (input): Promise<ToolText> => {
      const target = targetOf(input);
      if (target === null) {
        return failure(
          'Could not read the change',
          new HubToolError('Give either changeId, or both kind and itemId.'),
        );
      }
      try {
        const changes = await ops.readLibraryChange(target);
        if (changes.length === 0 && 'kind' in target) {
          return toolText(`No change is waiting for ${target.kind} ${target.itemId}.`);
        }
        return toolText(changes.map(detailText).join('\n\n'));
      } catch (error) {
        return failure('Could not read the change', error);
      }
    },
  );

export const withdrawLibraryChangeTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof changeIdInput>> =>
  tool(
    'withdraw_library_change',
    WITHDRAW_LIBRARY_CHANGE_DESCRIPTION,
    changeIdInput,
    async ({ changeId }): Promise<ToolText> => {
      try {
        const change = await ops.withdrawLibraryChange(changeId);
        return toolText(
          `Withdrew change ${change.id} (${whatOf(change)}). The owner can no longer approve it; the item is untouched.`,
        );
      } catch (error) {
        return failure('Could not withdraw the change', error);
      }
    },
  );
