import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';

import { formatAgo } from '@/lib/duration';

/** What a field is called in a list row's summary, by the name the server lists it under. */
const fieldWords: Readonly<Record<string, string>> = {
  defaultModel: 'model',
  defaultEffort: 'effort',
  roleIds: 'roles',
  ruleIds: 'rules',
  runbookIds: 'runbooks',
  projectIds: 'projects',
  excludedRuleIds: 'excluded rules',
  excludedRunbookIds: 'excluded runbooks',
};

/**
 * One line for a list row: the item and what the request touches ("agent Doc Reviewer: description,
 * tools, definition"), for a create the new item, for a delete "delete agent Doc Reviewer".
 */
export const changeSummary = (entry: LibraryChangeEntry): string => {
  if (entry.operation === 'delete') {
    return `delete ${entry.kind} ${entry.targetName}`;
  }
  return entry.operation === 'create'
    ? `new ${entry.kind} ${entry.targetName}`
    : `${entry.kind} ${entry.targetName}: ${entry.changedFields.map((field) => fieldWords[field] ?? field).join(', ')}`;
};

/** The operation's word, as the header's tag shows it. */
export const operationWord = (operation: LibraryChangeEntry['operation']): string =>
  ({ create: 'Create', update: 'Update', delete: 'Delete' })[operation];

/** Who proposed it, for a proposer that has been deleted since. */
export const proposerName = (entry: LibraryChangeEntry): string =>
  entry.proposerAgentName ?? 'Deleted agent';

/** How long ago, as "4m" in a list row, where the width is short. */
export const shortAge = (iso: string, now: number): string =>
  formatAgo(now - Date.parse(iso)).replace(/ ago$/, '');

/** The same, as "4m ago". */
export const longAge = (iso: string, now: number): string => formatAgo(now - Date.parse(iso));

const capitalized = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/**
 * Why an approval would be refused, for the banner on a stale pending request: the item changed
 * after the proposal, is gone, or (for a create) its name is taken now.
 */
export const staleMessage = (detail: LibraryChangeDetail): { lead: string; rest: string } => {
  const who = proposerName(detail);
  const rest = 'Approving is off; reject it and the agent can propose again.';
  if (detail.operation === 'create') {
    return { lead: `You already have another ${detail.kind} named ${detail.proposed.name}.`, rest };
  }
  if (detail.operation === 'delete') {
    return {
      lead:
        detail.current === null
          ? `The ${detail.kind} ${who} wanted to delete is gone already.`
          : `This ${detail.kind} changed after ${who} proposed deleting it.`,
      rest,
    };
  }
  return {
    lead:
      detail.current === null
        ? `The ${detail.kind} ${who} wanted to change no longer exists.`
        : `This ${detail.kind} changed after ${who} proposed this.`,
    rest,
  };
};

/** The hint beside a disabled Approve. */
export const staleHint = (detail: LibraryChangeDetail): string => {
  if (detail.operation === 'create') {
    return `Approving is off until the ${detail.kind} name is free.`;
  }
  return detail.operation === 'delete'
    ? `Deleting is off: the ${detail.kind} is not as it was when this was proposed.`
    : `Approving is off until the ${detail.kind} matches what was proposed.`;
};

/** What an approval did, for the confirmation: "Agent Doc Reviewer is updated." */
export const appliedMessage = (detail: LibraryChangeDetail): string =>
  `${capitalized(detail.kind)} ${detail.proposed.name} ${
    { create: 'is now in the library.', update: 'is updated.', delete: 'is deleted.' }[
      detail.operation
    ]
  }`;
