import type { Agent } from '../../library/api/types';
import type { NoteCleanup, NoteCleanupChange, NoteCleanupNote, Note } from '../../notes/api/types';
import type { Car } from '../../notes/logic/budget';
import { reaches } from '../../notes/logic/notes';

/*
 * What the Inbox says about a notes cleanup that the hub does not send: how many tokens each change
 * takes off the agent's always-on use, which notes it names, and what the proposal asks, in words.
 * The hub measures every note (`headerTokens`); a note it has not measured counts as nothing.
 */

/** Whether the note counts toward an agent's always-on use: live, and loaded in every session. */
const countsAlwaysOn = (note: NoteCleanupNote): boolean =>
  note.exists && note.archivedAt === null && note.trigger === 'ALWAYS';

/** The notes a change touches, ids in the order the change lists them. */
export const touchedIds = (change: NoteCleanupChange): ReadonlyArray<number> =>
  change.kind === 'merge' ? change.noteIds : [change.noteId];

/** Distinct notes the whole proposal touches. */
export const touchedCount = (cleanup: Pick<NoteCleanup, 'changes'>): number =>
  new Set(cleanup.changes.flatMap(touchedIds)).size;

/**
 * The tokens a change takes off the proposing agent's always-on use, the notes as they were
 * measured when the proposal was written. An archive frees the note's header; a merge frees its
 * sources' and adds the new note's; a narrowing frees the header only when it takes the note off
 * always-on (trigger to relevance).
 */
export const tokensSaved = (
  change: NoteCleanupChange,
  noteById: (id: number) => NoteCleanupNote | undefined,
): number => {
  const headerOf = (id: number): number => {
    const note = noteById(id);
    return note !== undefined && countsAlwaysOn(note) ? (note.headerTokens ?? 0) : 0;
  };
  if (change.kind === 'merge') {
    return (
      change.noteIds.reduce((sum, id) => sum + headerOf(id), 0) -
      (change.trigger === 'ALWAYS' ? (change.headerTokens ?? 0) : 0)
    );
  }
  if (change.kind === 'narrow') {
    return change.trigger === undefined ? 0 : headerOf(change.noteId);
  }
  return headerOf(change.noteId);
};

/** "1 note" / "3 notes". */
export const noteCount = (count: number): string => `${count} ${count === 1 ? 'note' : 'notes'}`;

/** "3 changes" / "1 change". */
export const changeCount = (count: number): string =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

/** The notes of `cleanup` named by `ids`, in that order; one the hub did not list reads as its id. */
export const notesNamed = (
  cleanup: Pick<NoteCleanup, 'notes'>,
  ids: ReadonlyArray<number>,
): Array<{ readonly id: number; readonly title: string }> =>
  ids.map((id) => {
    const note = cleanup.notes.find((one) => one.id === id);
    return { id, title: note !== undefined && note.exists ? note.title : `Note ${id} (deleted)` };
  });

/** A budget of 0 is Off: the project or hub has no limit, so there is no figure to name. */
export const budgetLimitText = (budgetTokens: number): string =>
  budgetTokens > 0 ? `of ${budgetTokens} tokens` : '(no budget limit)';

/** The one line a list row shows under the title: "3 changes · 539 → 443 of 500 tokens". */
export const cleanupLine = (cleanup: NoteCleanup): string =>
  cleanup.budget === null
    ? changeCount(cleanup.changes.length)
    : `${changeCount(cleanup.changes.length)} · ${cleanup.budget.before} → ${cleanup.budget.after} ${budgetLimitText(cleanup.budget.tokens)}`;

/**
 * The other agents a change reaches because a note it touches is shared with them (a role or every
 * agent), by id: they load the note too, so the change moves their always-on use as well. The
 * proposing agent is left out. O(touched notes × agents) time, O(agents) memory.
 */
export const otherAgentsReached = (
  change: NoteCleanupChange,
  notes: ReadonlyArray<NoteCleanupNote>,
  agents: ReadonlyArray<Agent>,
  proposingAgentId: number,
): Array<Agent> => {
  const shared = notes.filter((note) => touchedIds(change).includes(note.id) && note.exists);
  return agents.filter(
    (agent) =>
      agent.id !== proposingAgentId &&
      shared.some((note) => note.share !== 'none' && reaches(note, agent)),
  );
};

/**
 * A stand-in for the note a merge would write, so the "After" strip can draw its car. It is never
 * sent anywhere: the hub writes the real note at approval, under the cleanup's agent.
 */
export const noteOfMerge = (
  change: Extract<NoteCleanupChange, { kind: 'merge' }>,
  agentId: number,
  at: string,
  standInId: number,
): Note => ({
  id: standInId,
  userId: 0,
  agentId,
  projectIds: change.projectId === null ? [] : [change.projectId],
  title: change.title,
  readWhen: change.readWhen,
  body: change.body,
  share: change.share,
  trigger: change.trigger,
  expiresAt: null,
  lastConfirmedAt: at,
  archivedAt: null,
  // the stand-in of a note the owner has not approved yet: nobody has edited or archived it
  lastEditedByKind: null,
  lastEditedByAgentId: null,
  archivedByKind: null,
  archivedByAgentId: null,
  archiveReason: null,
  version: 1,
  headerTokens: change.headerTokens,
  contentTokens: change.contentTokens,
  createdAt: at,
  updatedAt: at,
  roleIds: change.roleIds,
});

const carKindOf = (share: NoteCleanupNote['share']): Car['kind'] => {
  if (share === 'all') {
    return 'all';
  }
  return share === 'role' ? 'role' : 'own';
};

/**
 * The always-on notes the agent would carry after the changes, as strip cars: the cars it carries
 * now, less the notes an archive, a merge or a trigger narrowing takes off and the notes a share
 * narrowing takes out of the agent's reach (another agent's note made private, or shared with a
 * role the agent does not hold), plus a car per merge that writes an always-on note. A narrowing to
 * a project keeps the note: the cleanup agent runs in that project. The hub's own `budget.after` is
 * the figure shown; this is the drawing of it, by the same rules. O(cars + changes) time, O(cars)
 * memory.
 */
export const carsAfter = (
  before: ReadonlyArray<Car>,
  cleanup: NoteCleanup,
  budgetTokens: number,
  agent: Pick<Agent, 'id' | 'roleIds'>,
): Array<Car> => {
  const gone = new Set(
    cleanup.changes.flatMap((change) =>
      change.kind === 'narrow' && change.trigger === undefined ? [] : touchedIds(change),
    ),
  );
  const sharedAfter = new Map(
    cleanup.changes.flatMap((change) =>
      change.kind === 'narrow' && change.share !== undefined
        ? [[change.noteId, { share: change.share, roleIds: change.roleIds ?? [] }] as const]
        : [],
    ),
  );
  const kept = before.filter((car) => {
    if (gone.has(car.note.id)) {
      return false;
    }
    const narrowed = sharedAfter.get(car.note.id);
    return narrowed === undefined || reaches({ agentId: car.note.agentId, ...narrowed }, agent);
  });
  const merged = cleanup.changes.flatMap((change, index): Array<Car> =>
    change.kind === 'merge' && change.trigger === 'ALWAYS'
      ? [
          {
            note: noteOfMerge(change, cleanup.agentId, cleanup.createdAt, -(index + 1)),
            kind: carKindOf(change.share),
            tokens: change.headerTokens,
            past: false,
          },
        ]
      : [],
  );
  let running = 0;
  return [...kept, ...merged].map((car) => {
    running += car.tokens ?? 0;
    return { ...car, past: budgetTokens > 0 && car.tokens !== null && running > budgetTokens };
  });
};

/**
 * The sentence that names the notes that changed since the proposal: the hub's own refusal once an
 * approval was refused, else the titles of the notes whose version moved (`staleNoteIds`).
 */
export const changedSentence = (
  cleanup: Pick<NoteCleanup, 'status' | 'refusal'>,
  changedTitles: ReadonlyArray<string>,
): string => {
  if (cleanup.status === 'refused' && cleanup.refusal !== null) {
    return cleanup.refusal;
  }
  return changedTitles.length === 0 ? '' : `Changed: ${changedTitles.join(', ')}.`;
};
