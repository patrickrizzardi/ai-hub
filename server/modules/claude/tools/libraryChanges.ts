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
import { textVersionOf } from '../../library/itemText';

/*
 * list_library_changes, read_library_change and withdraw_library_change: the Library change
 * requests write_agent, write_rule, write_runbook, write_role, write_project, write_org and the
 * delete tools file for the owner's Inbox. The list and the withdrawal cover only requests of the
 * calling agent (library/ownChanges.ts); the text they share is toolGroups/libraryBlock.ts's; the read also covers any request still pending, whoever
 * wrote it, by number or by item, so an agent sees a waiting change before a write replaces or
 * merges into it. Nothing else of the owner's is shown. Withdrawing sets the request to withdrawn, which the Inbox lists as
 * decided and no longer offers for approval. An agent has them while it holds a write or delete
 * tool (shared/validation/Claude.ts libraryChangeHubTools), or when its tool list names them.
 */

export const LIST_LIBRARY_CHANGES_DESCRIPTION =
  'Read-only: lists the Library change requests you wrote to, newest first, at most 50 (the answer says when older ones were left out).';

export const READ_LIBRARY_CHANGE_DESCRIPTION =
  "Read-only: reads a Library change request whole, by its changeId, or every change now waiting for one item, by kind and itemId. Shows the proposed fields word for word as the owner sees them, with the reason, status, owner's note and any apply error. A pending change can be read whoever wrote it; a decided one only by an agent that wrote to it. By item, an update and a delete of it are separate changes and both are shown; when none is waiting, the answer says so. A new item has no id yet: read its change by changeId. Refused for a changeId that does not exist or that is a decided change another agent wrote, and when you give both or neither of changeId and kind with itemId.";

export const WITHDRAW_LIBRARY_CHANGE_DESCRIPTION =
  "Withdraw one of your own pending Library change requests. It can no longer be approved, and the owner never sees it if it is still held; the item is untouched, no hub message follows, and you may propose again. A change that also holds another agent's work cannot be withdrawn (it would erase theirs): write the item again with onPending set to its number. Refused for a changeId that does not exist, that you did not write to, or that is no longer pending (the answer says how it was decided). Withdrawing is permanent.";

const RELEASE_LIBRARY_CHANGE_DESCRIPTION =
  "Release a held Library change to the owner's Inbox. Every change a write or delete tool files is held: the owner does not see it and cannot approve or reject it until it is released, so a pass over it (reading it, writing the item again to revise it) comes first. After release the owner decides it as usual; nothing is applied by releasing, and a later write to the change holds it again until you release it once more. Any pending change can be released, whoever wrote it. Refused for a changeId that does not exist, that is not a Library change, that is no longer pending, or that is not held (it is already in the Inbox).";

const changeIdInput = {
  changeId: z
    .number()
    .int()
    .positive()
    .describe('The number of your pending change (list_library_changes shows them)'),
};

const releaseInput = {
  changeId: z
    .number()
    .int()
    .positive()
    .describe(
      "The number of the held change, as a write tool's answer or read_library_change gave it",
    ),
};

const readInput = {
  changeId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "The change's number, as a write tool's answer or list_library_changes gave it; leave out when you give kind and itemId",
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
      "The item's id, as read_agent, read_rule, read_runbook, read_role or list_projects shows it; give it with kind",
    ),
};

const listInput = {
  status: z
    .enum(libraryChangeListStatuses)
    .optional()
    .describe('decided covers approved, rejected, replaced and withdrawn; leave out for pending'),
};

const whatOf = ({ kind, operation, targetName, targetId }: LibraryChangeEntry): string =>
  `${kind} ${operation} "${escapePromptText(targetName)}"${targetId === null ? '' : ` (id ${targetId})`}`;

const statusOf = ({ status, replacedById, decidedAt, held }: LibraryChangeEntry): string => {
  if (status === 'pending') {
    return held ? "pending, held (not in the owner's Inbox yet)" : 'pending';
  }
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

// The version of the text this change proposes, which a write's edits with onPending start from.
const versionLines = ({
  kind,
  operation,
  status,
  proposed,
}: LibraryChangeDetail): Array<string> => {
  const version =
    operation === 'delete' || status !== 'pending' ? null : textVersionOf(kind, proposed);
  return version === null ? [] : [`Version of the proposed text: ${version}`];
};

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
    ...versionLines(change),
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

export const releaseLibraryChangeTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof releaseInput>> =>
  tool(
    'release_library_change',
    RELEASE_LIBRARY_CHANGE_DESCRIPTION,
    releaseInput,
    async ({ changeId }): Promise<ToolText> => {
      try {
        const change = await ops.releaseLibraryChange(changeId);
        return toolText(
          `Released change ${change.id} (${whatOf(change)}). It is now in the owner's Inbox, waiting for their decision.`,
        );
      } catch (error) {
        return failure('Could not release the change', error);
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
