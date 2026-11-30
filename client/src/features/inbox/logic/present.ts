import type {
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeKind,
} from '@shared/validation/LibraryChange';

import { formatAgo } from '@/lib/duration';

/** What a field is called in a list row's summary, by the name the server lists it under. */
const fieldWords: Readonly<Record<string, string>> = {
  defaultModel: 'model',
  defaultEffort: 'effort',
  roleIds: 'roles',
  ruleIds: 'rules',
  runbookIds: 'runbooks',
  projectIds: 'projects',
  mcpServerIds: 'MCP servers',
  excludedRuleIds: 'excluded rules',
  excludedRunbookIds: 'excluded runbooks',
};

/** The kind of item as the Inbox names it: the org chart as "org chart", every other by its kind. */
export const kindWord = (kind: LibraryChangeKind): string => {
  if (kind === 'org') {
    return 'org chart';
  }
  if (kind === 'toolchain') {
    return 'toolchain';
  }
  return kind === 'sshAccess' ? 'SSH access' : kind;
};

/**
 * One line for a list row: the item and what the request touches ("agent Doc Reviewer: description,
 * tools, definition"), for a create "new agent: Doc Reviewer", for a delete "delete agent: Doc Reviewer", for an
 * org chart change how many edits it carries ("org chart: 4 changes", one changedFields entry each).
 */
export const changeSummary = (entry: LibraryChangeEntry): string => {
  if (entry.kind === 'org') {
    const count = entry.changedFields.length;
    return `org chart: ${count} ${count === 1 ? 'change' : 'changes'}`;
  }
  if (entry.kind === 'sshAccess' || entry.kind === 'toolchain') {
    return entry.targetName;
  }
  if (entry.operation === 'delete') {
    return `delete ${entry.kind}: ${entry.targetName}`;
  }
  return entry.operation === 'create'
    ? `new ${entry.kind}: ${entry.targetName}`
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
  if (detail.kind === 'sshAccess') {
    return {
      lead: 'Approving would be refused right now.',
      rest: `Check that your SSH switch is on, that you have a server, and that ${who} can still ask for access (its Tools tab). Or reject it.`,
    };
  }
  if (detail.kind === 'toolchain') {
    return {
      lead: 'Approving would be refused right now.',
      rest: `Check that ${detail.proposed.toolchainLabel} is switched on in Settings › Toolchains with ${detail.proposed.version} on its allowed list, that project ${detail.proposed.projectName} still exists and does not have it attached already. Or reject it.`,
    };
  }
  const rest = 'Approving is off; reject it and the agent can propose again.';
  if (detail.operation === 'create') {
    return {
      lead: `You already have another ${kindWord(detail.kind)} named ${detail.proposed.name}.`,
      rest,
    };
  }
  if (detail.operation === 'delete') {
    return {
      lead:
        detail.current === null
          ? `The ${kindWord(detail.kind)} ${who} wanted to delete is gone already.`
          : `This ${kindWord(detail.kind)} changed after ${who} proposed deleting it.`,
      rest,
    };
  }
  return {
    lead:
      detail.current === null
        ? `The ${kindWord(detail.kind)} ${who} wanted to change no longer exists.`
        : `This ${kindWord(detail.kind)} changed after ${who} proposed this.`,
    rest,
  };
};

/** The hint beside a disabled Approve. */
export const staleHint = (detail: LibraryChangeDetail): string => {
  if (detail.kind === 'toolchain') {
    return 'Approving is off until the toolchain version can be attached to the project.';
  }
  if (detail.kind === 'sshAccess') {
    return 'Approving is off until SSH is on, you have a server and the agent can ask.';
  }
  if (detail.operation === 'create') {
    return `Approving is off until the ${kindWord(detail.kind)} name is free.`;
  }
  return detail.operation === 'delete'
    ? `Deleting is off: the ${kindWord(detail.kind)} is not as it was when this was proposed.`
    : `Approving is off until the ${kindWord(detail.kind)} matches what was proposed.`;
};

/** What an approval did, for the confirmation: "Agent Doc Reviewer is updated." */
export const appliedMessage = (detail: LibraryChangeDetail): string => {
  if (detail.kind === 'sshAccess') {
    return `${proposerName(detail)} now has ${detail.proposed.name}.`;
  }
  if (detail.kind === 'toolchain') {
    return `${detail.proposed.toolchainLabel} ${detail.proposed.version} is now attached to project ${detail.proposed.projectName}.`;
  }
  return detail.kind === 'org'
    ? 'The org chart is updated.'
    : `${capitalized(detail.kind)} ${detail.proposed.name} ${
        { create: 'is now in the library.', update: 'is updated.', delete: 'is deleted.' }[
          detail.operation
        ]
      }`;
};
