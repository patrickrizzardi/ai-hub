import { NoteInputSchema } from '../../../shared/validation/Note';
import type { NoteShare, NoteView } from '../../../shared/validation/Note';
import {
  NOTE_CLEANUP_CHANGES_MAX,
  NoteCleanupReasonSchema,
} from '../../../shared/validation/NoteCleanup';
import type { NoteCleanupChange } from '../../../shared/validation/NoteCleanup';
import {
  findDuplicateTitle,
  projectsOfAnswer,
  shareOfAnswers,
  triggerOfAnswer,
} from '../claude/tools/noteAnswers';
import type {
  CleanupAppliesTo,
  HeldRole,
  NoteSharing,
  WhoElseActs,
} from '../claude/tools/noteAnswers';
import { fail, NoteError, parseInput, succeed } from './errors';
import { escapePromptText } from './promptText';
import type { NoteResult } from './errors';

/*
 * The rules of a notes cleanup proposal that need no database (sessions/hubNoteCleanup.ts makes
 * the calls that do): which notes a change may name, how the agent's answers become a concrete
 * change, and what the changes do to the agent's always-on use. Every refusal is an 'invalid'
 * NoteError whose message the agent reads, naming the change by its position and what to do.
 *
 * A change may name any note in the agent's audience (the notes its sessions load: its own, shared
 * with its role, shared with every agent; global and its project's), not only its own: a proposal
 * writes nothing and the owner decides. A note outside the audience is refused with the same words
 * whether it exists or not. Each note is in at most one change. Text goes through the notes
 * module's schema, so the 'Read when' prefix and the 80/300 caps hold. A narrowing must make the
 * audience smaller; one that widens or changes nothing is refused.
 */

// What the agent gives for one change; sessions/hubNoteCleanup.ts hands it over from the tool.
export type ProposedChange =
  | { kind: 'archive'; noteId: number; reason: string }
  | {
      kind: 'merge';
      noteIds: Array<number>;
      title: string;
      readWhen: string;
      body: string;
      mustNeverBeMissed: boolean;
      appliesTo: CleanupAppliesTo;
      whoElseActs: WhoElseActs;
      role?: string | undefined;
      reason: string;
    }
  | {
      kind: 'narrow';
      noteId: number;
      reason: string;
      toRelevance?: boolean | undefined;
      toThisProject?: boolean | undefined;
      toRole?: string | undefined;
      toOnlyMe?: boolean | undefined;
    };

export interface CleanupContext {
  agentId: number;
  // the session's project; null for a session with no project
  projectId: number | null;
  // the agent's audience for that project (notes/audience.ts), with each note's role ids
  audience: ReadonlyArray<NoteView>;
  heldRoles: ReadonlyArray<HeldRole>;
}

const refuse = <T>(position: number, kind: string, message: string): NoteResult<T> =>
  fail(
    new NoteError(`Change ${position + 1} (${kind}): ${message} Nothing was proposed.`, 'invalid'),
  );

const shareRank: Record<NoteShare, number> = { none: 0, role: 1, all: 2 };

// True when `next` reaches strictly fewer agents than `current`.
export const isNarrowerShare = (
  current: { share: NoteShare; roleIds: ReadonlyArray<number> },
  next: NoteSharing,
): boolean => {
  if (shareRank[next.share] !== shareRank[current.share]) {
    return shareRank[next.share] < shareRank[current.share];
  }
  return (
    next.share === 'role' &&
    next.roleIds.length < current.roleIds.length &&
    next.roleIds.every((roleId) => current.roleIds.includes(roleId))
  );
};

const notInAudience = (noteId: number): string =>
  `Note ${noteId} is not one of the notes you can see (list_notes shows them), so it cannot be part of a cleanup.`;

const resolveNarrow = (
  position: number,
  change: Extract<ProposedChange, { kind: 'narrow' }>,
  note: NoteView,
  context: CleanupContext,
): NoteResult<NoteCleanupChange> => {
  const asked = [change.toRelevance, change.toThisProject, change.toRole, change.toOnlyMe].filter(
    (answer) => answer !== undefined && answer !== false,
  );
  if (asked.length === 0) {
    return refuse(
      position,
      'narrow',
      'name what to narrow: toRelevance, toThisProject, toRole or toOnlyMe.',
    );
  }
  if (change.toRole !== undefined && change.toOnlyMe === true) {
    return refuse(position, 'narrow', 'toRole and toOnlyMe both set the audience: give one.');
  }
  const narrowed: Extract<NoteCleanupChange, { kind: 'narrow' }> = {
    kind: 'narrow',
    noteId: note.id,
    reason: change.reason,
  };
  if (change.toRelevance === true) {
    if (note.trigger !== 'ALWAYS') {
      return refuse(position, 'narrow', `note ${note.id} is a relevance note already.`);
    }
    narrowed.trigger = 'RELEVANCE';
  }
  if (change.toThisProject === true) {
    if (note.projectIds.length === 1 && note.projectIds[0] === context.projectId) {
      return refuse(position, 'narrow', `note ${note.id} belongs to this project only already.`);
    }
    if (context.projectId === null) {
      return refuse(
        position,
        'narrow',
        'this session has no project, so "toThisProject" has no project to name.',
      );
    }
    narrowed.projectId = context.projectId;
  }
  if (change.toRole !== undefined || change.toOnlyMe === true) {
    const sharing = shareOfAnswers(
      change.toRole === undefined ? 'only-me' : 'agents-sharing-my-role',
      change.toRole,
      context.heldRoles,
    );
    if (!sharing.ok) return refuse(position, 'narrow', sharing.error.message);
    if (!isNarrowerShare(note, sharing.value)) {
      return refuse(
        position,
        'narrow',
        `note ${note.id} is not shared more widely than that already (${note.share}), so it is not narrower.`,
      );
    }
    narrowed.share = sharing.value.share === 'role' ? 'role' : 'none';
    narrowed.roleIds = sharing.value.roleIds;
  }
  return succeed(narrowed);
};

const resolveMerge = (
  position: number,
  change: Extract<ProposedChange, { kind: 'merge' }>,
  context: CleanupContext,
): NoteResult<NoteCleanupChange> => {
  const project = projectsOfAnswer(change.appliesTo, context.projectId, undefined);
  if (!project.ok) return refuse(position, 'merge', project.error.message);
  const sharing = shareOfAnswers(change.whoElseActs, change.role, context.heldRoles);
  if (!sharing.ok) return refuse(position, 'merge', sharing.error.message);
  const trigger = triggerOfAnswer(change.mustNeverBeMissed);
  const note = parseInput(NoteInputSchema, {
    agentId: context.agentId,
    title: change.title,
    readWhen: change.readWhen,
    body: change.body,
    trigger,
    share: sharing.value.share,
    roleIds: sharing.value.roleIds,
    projectIds: project.value,
  });
  if (!note.ok) {
    const issues = note.error.issues.map(({ path, message }) => `${path}: ${message}`).join('; ');
    return refuse(position, 'merge', `${issues}.`);
  }
  const touched = new Set(change.noteIds);
  const duplicate = findDuplicateTitle(
    note.value.title,
    context.audience.filter((candidate) => !touched.has(candidate.id)),
  );
  if (duplicate !== undefined) {
    return refuse(
      position,
      'merge',
      `a note you can see already has this title: note ${duplicate.id} "${escapePromptText(duplicate.title)}". Merge into that note by listing it in noteIds, or give the merged note a title that tells them apart.`,
    );
  }
  return succeed({
    kind: 'merge',
    noteIds: [...touched].sort((first, second) => first - second),
    title: note.value.title,
    readWhen: note.value.readWhen,
    body: note.value.body,
    trigger,
    share: note.value.share,
    roleIds: note.value.roleIds,
    projectId: note.value.projectIds[0] ?? null,
    reason: change.reason,
    headerTokens: null,
    contentTokens: null,
  });
};

export interface ResolvedCleanup {
  changes: Array<NoteCleanupChange>;
  // touched note id to the version read now
  versions: Record<string, number>;
}

/*
 * The proposal's changes as stored, or the first refusal. Checks cheapest first: the number of
 * changes, then each change in order (the reason, that its notes are in the audience, that no note
 * is in two changes, then its own rules). O(changes x audience) time, O(audience) memory.
 */
export const resolveChanges = (
  proposed: ReadonlyArray<ProposedChange>,
  context: CleanupContext,
): NoteResult<ResolvedCleanup> => {
  if (proposed.length === 0 || proposed.length > NOTE_CLEANUP_CHANGES_MAX) {
    return fail(
      new NoteError(
        `Propose between 1 and ${NOTE_CLEANUP_CHANGES_MAX} changes. Nothing was proposed.`,
        'invalid',
      ),
    );
  }
  const byId = new Map(context.audience.map((note) => [note.id, note]));
  const versions: Record<string, number> = {};
  const changes: Array<NoteCleanupChange> = [];
  for (const [position, change] of proposed.entries()) {
    const reason = parseInput(NoteCleanupReasonSchema, change.reason);
    if (!reason.ok) {
      return refuse(position, change.kind, 'give a reason of 1 to 500 characters.');
    }
    const ids = change.kind === 'merge' ? [...new Set(change.noteIds)] : [change.noteId];
    if (change.kind === 'merge' && ids.length < 2) {
      return refuse(position, 'merge', 'a merge lists two or more different notes in noteIds.');
    }
    const notes: Array<NoteView> = [];
    for (const id of ids) {
      const note = byId.get(id);
      if (note === undefined) return refuse(position, change.kind, notInAudience(id));
      if (String(id) in versions) {
        return refuse(
          position,
          change.kind,
          `note ${id} is already in another change. A note goes in one change only.`,
        );
      }
      versions[String(id)] = note.version;
      notes.push(note);
    }
    const resolved = resolveOne(position, { ...change, reason: reason.value }, notes, context);
    if (!resolved.ok) return resolved;
    changes.push(resolved.value);
  }
  return succeed({ changes, versions });
};

// One change whose notes are in the audience and unclaimed, by its kind's rules.
const resolveOne = (
  position: number,
  change: ProposedChange,
  notes: ReadonlyArray<NoteView>,
  context: CleanupContext,
): NoteResult<NoteCleanupChange> => {
  if (change.kind === 'archive') {
    return succeed({ kind: 'archive', noteId: change.noteId, reason: change.reason });
  }
  if (change.kind === 'merge') return resolveMerge(position, change, context);
  const [note] = notes;
  return note === undefined
    ? refuse(position, 'narrow', notInAudience(change.noteId))
    : resolveNarrow(position, change, note, context);
};

/*
 * The agent's always-on use after the changes, given its use now: the header tokens of the always-on
 * notes the changes take out of its audience (archives, merged originals, always-on notes made
 * relevance, notes narrowed to an audience the agent is not in) come off, and each merged note's
 * measured header goes on when it is always-on. `mergedHeaders` has one count per merge, in order.
 * A note with no count yet adds and removes nothing, as in the budget. O(changes x audience).
 */
export const useAfter = (
  usedNow: number,
  changes: ReadonlyArray<NoteCleanupChange>,
  context: Pick<CleanupContext, 'agentId' | 'audience' | 'heldRoles'>,
  mergedHeaders: ReadonlyArray<number>,
): number => {
  const byId = new Map(context.audience.map((note) => [note.id, note]));
  const headerOf = (id: number): number => {
    const note = byId.get(id);
    return note?.trigger === 'ALWAYS' ? (note.headerTokens ?? 0) : 0;
  };
  const heldRoleIds = new Set(context.heldRoles.map((role) => role.id));
  let used = usedNow;
  let merges = 0;
  for (const change of changes) {
    if (change.kind === 'archive') used -= headerOf(change.noteId);
    else if (change.kind === 'merge') {
      for (const id of change.noteIds) used -= headerOf(id);
      if (change.trigger === 'ALWAYS') used += mergedHeaders[merges] ?? 0;
      merges += 1;
    } else {
      const note = byId.get(change.noteId);
      if (note === undefined) continue;
      const share = change.share ?? note.share;
      const roleIds = change.share === undefined ? note.roleIds : (change.roleIds ?? []);
      const stillSees =
        note.agentId === context.agentId ||
        share === 'all' ||
        (share === 'role' && roleIds.some((roleId) => heldRoleIds.has(roleId)));
      if (change.trigger === 'RELEVANCE' || !stillSees) used -= headerOf(change.noteId);
    }
  }
  return used;
};
