import type {
  LibraryChangeAuthor,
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

const nameOfMissingAgent = (
  kind: LibraryChangeEntry['kind'],
  agentId: number | null,
  sessionId: string | null,
): string =>
  kind === 'git' && agentId === null && sessionId === null ? 'The hub' : 'Deleted agent';

/** Who proposed it, for a proposer that has been deleted since. */
export const proposerName = (entry: LibraryChangeEntry): string =>
  entry.proposerAgentName ??
  nameOfMissingAgent(entry.kind, entry.proposerAgentId, entry.proposerSessionId);

/** How long ago, as "4m" in a list row, where the width is short. */
export const shortAge = (iso: string, now: number): string =>
  formatAgo(now - Date.parse(iso)).replace(/ ago$/, '');

/** The same, as "4m ago". */
export const longAge = (iso: string, now: number): string => formatAgo(now - Date.parse(iso));

const capitalized = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/**
 * Why an approval would be refused, for the banner on a stale pending request. Only a request the
 * server does not fold (a git action, SSH access, a toolchain) can be stale; a Library request
 * (agent, rule, runbook, role, project, org chart) is rebased on approval or sent back to its
 * authors instead (cardMode).
 */
export const staleMessage = (detail: LibraryChangeDetail): { lead: string; rest: string } => {
  const lead = 'Approving would be refused right now.';
  if (detail.kind === 'sshAccess') {
    return {
      lead,
      rest: `Check that your SSH switch is on, that you have a server, and that ${proposerName(detail)} can still ask for access (its Tools tab). Or reject it.`,
    };
  }
  if (detail.kind === 'toolchain') {
    return {
      lead,
      rest: `Check that ${detail.proposed.toolchainLabel} is switched on in Settings › Toolchains with ${detail.proposed.version} on its allowed list, that project ${detail.proposed.projectName} still exists and does not have it attached already. Or reject it.`,
    };
  }
  return { lead, rest: `${detail.blocker ?? 'The request no longer applies.'} Or reject it.` };
};

/** A request of a kind the server does not fold (git action, SSH access, toolchain) can still be refused on approval. */
export const canBeRefused = (entry: LibraryChangeEntry): boolean =>
  entry.kind === 'git' || entry.kind === 'sshAccess' || entry.kind === 'toolchain';

/** The hint beside a disabled Approve of a request that is not folded. */
export const staleHint = (detail: LibraryChangeDetail): string => {
  if (detail.kind === 'toolchain') {
    return 'Approving is off until the toolchain version can be attached to the project.';
  }
  if (detail.kind === 'sshAccess') {
    return 'Approving is off until SSH is on, you have a server and the agent can ask.';
  }
  return 'Approving is off until the request can be applied.';
};

/**
 * What the owner can do with a waiting request: `decide` (Approve and Reject; approving rebases the
 * request onto the item as it is now), `updating` (it clashed on approval and is with its authors:
 * no button), or `dismiss` (it clashed and no author can redo it: Dismiss is the only button).
 */
export type CardMode = 'decide' | 'updating' | 'dismiss';

export const cardMode = (entry: LibraryChangeEntry): CardMode => {
  if (entry.clash === null) {
    return 'decide';
  }
  return entry.clash.redoable && entry.clash.beingUpdatedBy.length > 0 ? 'updating' : 'dismiss';
};

/** "Doc Reviewer", "Doc Reviewer and Rule Writer", "A, B and C": every author of a card, once. */
export const authorName = (kind: LibraryChangeEntry['kind'], author: LibraryChangeAuthor): string =>
  author.agentName ?? nameOfMissingAgent(kind, author.agentId, author.sessionId);

export const authorNames = (entry: LibraryChangeEntry): string => {
  const names = [...new Set(entry.authors.map((author) => authorName(entry.kind, author)))];
  const last = names.pop();
  if (last === undefined) {
    return proposerName(entry);
  }
  return names.length === 0 ? last : `${names.join(', ')} and ${last}`;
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
