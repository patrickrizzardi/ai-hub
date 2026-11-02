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
 * tools, definition"), or for a create the new item.
 */
export const changeSummary = (entry: LibraryChangeEntry): string =>
  entry.operation === 'create'
    ? `new ${entry.kind} ${entry.targetName}`
    : `${entry.kind} ${entry.targetName}: ${entry.changedFields.map((field) => fieldWords[field] ?? field).join(', ')}`;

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
  return {
    lead:
      detail.current === null
        ? `The ${detail.kind} ${who} wanted to change no longer exists.`
        : `This ${detail.kind} changed after ${who} proposed this.`,
    rest,
  };
};

/** The hint beside a disabled Approve. */
export const staleHint = (detail: LibraryChangeDetail): string =>
  detail.operation === 'create'
    ? `Approving is off until the ${detail.kind} name is free.`
    : `Approving is off until the ${detail.kind} matches what was proposed.`;

/** What an approval did, for the confirmation: "Agent Doc Reviewer is updated." */
export const appliedMessage = (detail: LibraryChangeDetail): string =>
  `${capitalized(detail.kind)} ${detail.proposed.name} ${
    detail.operation === 'create' ? 'is now in the library.' : 'is updated.'
  }`;
