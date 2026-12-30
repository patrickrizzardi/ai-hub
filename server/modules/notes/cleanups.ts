import { Op, UniqueConstraintError } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Note from '../../database/models/Note';
import NoteCleanup from '../../database/models/NoteCleanup';
import Project from '../../database/models/Project';
import { NoteUpdateSchema } from '../../../shared/validation/Note';
import type { NoteEditor, NoteInput, NoteView } from '../../../shared/validation/Note';
import {
  NoteCleanupApproveSchema,
  NoteCleanupListQuerySchema,
} from '../../../shared/validation/NoteCleanup';
import type {
  NoteCleanupChange,
  NoteCleanupNote,
  NoteCleanupNarrow,
  NoteCleanupView,
} from '../../../shared/validation/NoteCleanup';
import { publishRowUpdated } from '../library/rowUpdated';
import { storeNoteCounts } from './counts';
import { attempt, fail, NoteError, noSuchNote, parseInput, succeed } from './errors';
import type { NoteResult } from './errors';
import {
  archiveNoteInTransaction,
  createNoteInTransaction,
  publishNotes,
  updateNoteInTransaction,
  viewsOfNotes,
} from './notes';
import { findOwned } from '../findOwned';

/*
 * The notes cleanup proposals (shared/validation/NoteCleanup.ts has the shapes and the statuses):
 * the store behind the owner's Inbox item and the agent's propose_notes_cleanup tool
 * (sessions/hubNoteCleanup.ts). Every function takes the owner's userId and filters on it, so a
 * proposal that belongs to someone else is a 'notFound', and answers a NoteResult: nothing is
 * thrown past this module.
 *
 * A proposal writes no note. Only an approval does: it locks the proposal row, then every touched
 * note row (in id order, so two approvals cannot deadlock), refuses the whole proposal when any of
 * them is gone or has a version other than the one recorded (the proposal becomes 'refused', no
 * note is touched), and otherwise applies every change in that one transaction through the notes
 * module's own writes (notes.ts ...InTransaction), so the notes' versions, token-count reset and
 * archive rules are the notes module's. A merge writes the new note under the cleanup's agent and
 * archives the originals; its measured token counts are stored once the transaction has committed.
 * Every note write is pushed to its owner as a 'rowUpdated' message after the commit, as every note
 * write is; so is the proposal itself, for the Inbox.
 */

const ACTIVE = ['started', 'open'] as const;

// An approved proposal writes its notes as the owner: they decided it, whoever proposed it. An
// archive keeps the proposal's reason; a merged original says which note replaced it.
const OWNER: NoteEditor = { kind: 'owner' };

const options = (transaction: Transaction | undefined): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

// Every note a change touches: the one, or the merged ones.
export const noteIdsOfChange = (change: NoteCleanupChange): Array<number> =>
  change.kind === 'merge' ? change.noteIds : [change.noteId];

export const noteIdsOfChanges = (changes: ReadonlyArray<NoteCleanupChange>): Array<number> => [
  ...new Set(changes.flatMap(noteIdsOfChange)),
];

const noteCleanupNote = (view: NoteView): NoteCleanupNote => ({
  id: view.id,
  agentId: view.agentId,
  projectIds: view.projectIds,
  title: view.title,
  readWhen: view.readWhen,
  trigger: view.trigger,
  share: view.share,
  roleIds: view.roleIds,
  version: view.version,
  archivedAt: view.archivedAt,
  headerTokens: view.headerTokens,
  exists: true,
});

const goneNote = (id: number): NoteCleanupNote => ({
  id,
  agentId: 0,
  projectIds: [],
  title: '',
  readWhen: '',
  trigger: 'RELEVANCE',
  share: 'none',
  roleIds: [],
  version: 0,
  archivedAt: null,
  headerTokens: null,
  exists: false,
});

// The notes with these ids as they are now, one per id, a deleted one marked as gone.
const notesNow = async (
  userId: number,
  ids: ReadonlyArray<number>,
  transaction?: Transaction,
): Promise<Array<NoteCleanupNote>> => {
  if (ids.length === 0) return [];
  const rows = await Note.findAll({ where: { id: [...ids], userId }, ...options(transaction) });
  const views = await viewsOfNotes(rows, transaction);
  return ids.map((id) => {
    const found = views.find((view) => view.id === id);
    return found === undefined ? goneNote(id) : noteCleanupNote(found);
  });
};

// The touched notes whose version is not the recorded one now, or that are gone.
const staleIdsOf = (
  notes: ReadonlyArray<NoteCleanupNote>,
  versions: Readonly<Record<string, number>>,
): Array<number> =>
  notes
    .filter((note) => !note.exists || note.version !== versions[String(note.id)])
    .map((note) => note.id);

/*
 * The proposal as the API returns it, with its touched notes as they are now. O(changes) time and
 * memory, two queries (the notes and their role links).
 */
const viewOfCleanup = async (
  row: NoteCleanup,
  transaction?: Transaction,
): Promise<NoteCleanupView> => {
  const notes = await notesNow(row.userId, noteIdsOfChanges(row.changes), transaction);
  return {
    id: row.id,
    agentId: row.agentId,
    projectId: row.projectId,
    sessionId: row.sessionId,
    status: row.status,
    summary: row.summary,
    changes: row.changes,
    notes,
    versions: row.noteVersions,
    staleNoteIds: row.status === 'open' ? staleIdsOf(notes, row.noteVersions) : [],
    budget:
      row.budgetTokens === null || row.budgetBefore === null || row.budgetAfter === null
        ? null
        : { tokens: row.budgetTokens, before: row.budgetBefore, after: row.budgetAfter },
    refusal: row.refusal,
    proposedAt: row.proposedAt,
    decidedAt: row.decidedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

// Sent after a write committed, to the proposal's owner's open clients, for the Inbox.
const publishCleanup = (view: NoteCleanupView, userId: number): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'noteCleanup', row: view });
};

const lockCleanup = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<NoteCleanup> => {
  const row = await NoteCleanup.findOne({
    where: { id, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (row === null) throw noSuchCleanup();
  return row;
};

const noSuchCleanup = (): NoteError => new NoteError('No such notes cleanup', 'notFound');

const runningWhere = (
  userId: number,
  agentId: number,
  projectId: number | null,
): WhereOptions<NoteCleanup> => ({ userId, agentId, projectId, status: [...ACTIVE] });

/*
 * The agent's and project's running cleanup (status 'started' or 'open'), or a new 'started' one
 * for `sessionId`, which the caller then starts the session under. The agent and project must be the
 * user's (a 'notFound' otherwise). The partial unique index (migration 99) is what keeps two
 * from running: a start that loses the race to it answers the winner's row.
 */
export const reserveCleanup = async (
  userId: number,
  agentId: number,
  projectId: number | null,
  sessionId: string,
): Promise<NoteResult<{ cleanup: NoteCleanup; created: boolean }>> =>
  attempt(async () => {
    if ((await Agent.count({ where: { id: agentId, userId } })) === 0) {
      throw new NoteError('No such agent', 'notFound');
    }
    if (projectId !== null && (await Project.count({ where: { id: projectId, userId } })) === 0) {
      throw new NoteError('No such project', 'notFound');
    }
    const running = await NoteCleanup.findOne({ where: runningWhere(userId, agentId, projectId) });
    if (running !== null) return { cleanup: running, created: false };
    try {
      const cleanup = await NoteCleanup.create({
        userId,
        agentId,
        projectId,
        sessionId,
        status: 'started',
      });
      return { cleanup, created: true };
    } catch (error) {
      if (!(error instanceof UniqueConstraintError)) throw error;
      const winner = await NoteCleanup.findOne({ where: runningWhere(userId, agentId, projectId) });
      if (winner === null) throw error;
      return { cleanup: winner, created: false };
    }
  });

// Forgets a cleanup whose session never started, so the agent's next start is a fresh one.
export const abandonCleanup = async (cleanup: NoteCleanup): Promise<NoteResult<null>> =>
  attempt(async () => {
    await NoteCleanup.destroy({
      where: { id: cleanup.id, userId: cleanup.userId, status: 'started' },
    });
    return null;
  });

/*
 * Whether the session is a notes cleanup session of this user (and of this agent, when given): it
 * has a cleanup row, whatever its status, so the owner can talk the agent into a new proposal after
 * rejecting one.
 */
export const isCleanupSession = async (
  userId: number,
  sessionId: string,
  agentId?: number,
): Promise<NoteResult<boolean>> =>
  attempt(
    async () =>
      (await NoteCleanup.count({
        where: { userId, sessionId, ...(agentId === undefined ? {} : { agentId }) },
      })) > 0,
  );

// What the agent's propose_notes_cleanup call stores (sessions/hubNoteCleanup.ts validates it).
export interface CleanupProposal {
  summary: string | null;
  changes: Array<NoteCleanupChange>;
  // touched note id to the version read when the proposal was made
  versions: Record<string, number>;
  budget: { tokens: number; before: number; after: number };
}

/*
 * Records the agent's proposal for its session: onto the session's running cleanup when it has one
 * ('started', or 'open' when the agent sends a better one, which replaces the earlier), otherwise as
 * a new one (the session's earlier cleanup was decided; the owner may have talked it into trying
 * again). A session that is not a cleanup session is a 'notFound'. No note is read or written.
 */
export const storeProposal = async (
  userId: number,
  sessionId: string,
  agentId: number,
  proposal: CleanupProposal,
): Promise<NoteResult<NoteCleanupView>> => {
  const result = await attempt(async () => {
    try {
      return await storeProposalRow(userId, sessionId, agentId, proposal);
    } catch (error) {
      // the session's earlier cleanup was decided and the owner started another for the same agent
      // and project since: the partial unique index (migration 99) allows one running
      if (!(error instanceof UniqueConstraintError)) throw error;
      throw new NoteError(
        'Another notes cleanup session of yours is already running for this project, so this session cannot propose. Nothing was proposed. Tell the owner to use that session.',
        'conflict',
      );
    }
  });
  if (result.ok) publishCleanup(result.value, userId);
  return result;
};

const storeProposalRow = async (
  userId: number,
  sessionId: string,
  agentId: number,
  proposal: CleanupProposal,
): Promise<NoteCleanupView> =>
  sequelize.transaction(async (transaction) => {
    const latest = await NoteCleanup.findOne({
      where: { userId, sessionId, agentId },
      order: [['id', 'DESC']],
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (latest === null) throw new NoteError('This is not a notes cleanup session', 'notFound');
    // an approval names the proposal by proposedAt (approveCleanup), so a replacement must move it
    // even within the same millisecond or after the clock stepped back; the row lock serializes this
    const proposedAt = new Date(
      Math.max(Date.now(), (latest.proposedAt?.getTime() ?? Number.NEGATIVE_INFINITY) + 1),
    );
    const fields = {
      status: 'open' as const,
      summary: proposal.summary,
      changes: proposal.changes,
      noteVersions: proposal.versions,
      budgetBefore: proposal.budget.before,
      budgetAfter: proposal.budget.after,
      budgetTokens: proposal.budget.tokens,
      refusal: null,
      proposedAt,
      decidedAt: null,
    };
    const stored = (ACTIVE as ReadonlyArray<string>).includes(latest.status)
      ? await latest.update(fields, { transaction })
      : await NoteCleanup.create(
          {
            userId,
            agentId,
            projectId: latest.projectId,
            sessionId,
            ...fields,
          },
          { transaction },
        );
    return viewOfCleanup(stored, transaction);
  });

/*
 * The user's proposals, newest first, narrowed by the query (NoteCleanup.ts NoteCleanupListQuery):
 * the open ones (default), the decided ones or both. A cleanup still 'started' has nothing to show
 * and is never listed.
 */
export const findCleanups = async (
  userId: number,
  query: unknown,
): Promise<NoteResult<Array<NoteCleanupView>>> => {
  const parsed = parseInput(NoteCleanupListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { status } = parsed.value;
  const statuses = {
    open: ['open'],
    decided: ['approved', 'rejected', 'refused'],
    all: ['open', 'approved', 'rejected', 'refused'],
  }[status];
  return attempt(async () => {
    const rows = await NoteCleanup.findAll({
      where: { userId, status: statuses },
      order: [['id', 'DESC']],
    });
    // O(proposals) queries, two each; the owner has few proposals
    return Promise.all(rows.map(async (row) => viewOfCleanup(row)));
  });
};

export const findCleanup = async (
  userId: number,
  id: number,
): Promise<NoteResult<NoteCleanupView>> =>
  attempt(async () => {
    const row = await NoteCleanup.findOne({
      where: { id, userId, status: { [Op.ne]: 'started' } },
    });
    if (row === null) throw noSuchCleanup();
    return viewOfCleanup(row);
  });

// The update that applies a narrowing: the note as it is with the fields the change names replaced.
const narrowedUpdate = (current: NoteView, change: NoteCleanupNarrow): unknown => ({
  version: current.version,
  title: current.title,
  readWhen: current.readWhen,
  body: current.body,
  trigger: change.trigger ?? current.trigger,
  share: change.share ?? current.share,
  roleIds: change.share === undefined ? current.roleIds : (change.roleIds ?? []),
  projectIds: change.projectId === undefined ? current.projectIds : [change.projectId],
});

interface Applied {
  views: Array<NoteView>;
  // merged notes with the counts measured at the proposal, stored after the commit
  counted: Array<{ view: NoteView; headerTokens: number; contentTokens: number }>;
  changes: Array<NoteCleanupChange>;
}

// Applies every change, in the transaction that holds the proposal's and the notes' locks.
const applyChanges = async (cleanup: NoteCleanup, transaction: Transaction): Promise<Applied> => {
  const { userId } = cleanup;
  const applied: Applied = { views: [], counted: [], changes: [] };
  for (const change of cleanup.changes) {
    if (change.kind === 'archive') {
      const archived = await archiveNoteInTransaction(
        userId,
        change.noteId,
        { editor: OWNER, reason: change.reason },
        transaction,
      );
      if (archived.written) applied.views.push(archived.view);
      applied.changes.push(change);
    } else if (change.kind === 'narrow') {
      const [current] = await viewsOfNotes(
        [await heldNote(userId, change.noteId, transaction)],
        transaction,
      );
      if (current === undefined) throw noSuchNote();
      const update = parseInput(NoteUpdateSchema, narrowedUpdate(current, change));
      if (!update.ok) throw update.error;
      applied.views.push(
        await updateNoteInTransaction(userId, change.noteId, update.value, {
          editor: OWNER,
          transaction,
        }),
      );
      applied.changes.push(change);
    } else {
      const created = await createNoteInTransaction(
        userId,
        mergedNote(cleanup.agentId, change),
        OWNER,
        transaction,
      );
      applied.views.push(created);
      if (change.headerTokens !== null && change.contentTokens !== null) {
        applied.counted.push({
          view: created,
          headerTokens: change.headerTokens,
          contentTokens: change.contentTokens,
        });
      }
      for (const noteId of change.noteIds) {
        const archived = await archiveNoteInTransaction(
          userId,
          noteId,
          { editor: OWNER, reason: `Merged into note ${created.id}` },
          transaction,
        );
        if (archived.written) applied.views.push(archived.view);
      }
      applied.changes.push({ ...change, createdNoteId: created.id });
    }
  }
  return applied;
};

const heldNote = async (userId: number, id: number, transaction: Transaction): Promise<Note> => {
  const row = await findOwned(Note, { id, userId, transaction }, noSuchNote);
  return row;
};

// The note a merge writes, in the notes module's input form; text already normalized at proposal.
const mergedNote = (
  agentId: number,
  change: Extract<NoteCleanupChange, { kind: 'merge' }>,
): NoteInput => ({
  agentId,
  title: change.title,
  readWhen: change.readWhen,
  body: change.body,
  trigger: change.trigger,
  share: change.share,
  roleIds: change.roleIds,
  projectIds: change.projectId === null ? [] : [change.projectId],
  expiresAt: null,
});

const staleSentence = (stale: ReadonlyArray<NoteCleanupNote>): string => {
  const named = stale.map((note) =>
    note.exists ? `note ${note.id} "${note.title}"` : `note ${note.id} (deleted)`,
  );
  return `Not applied: ${named.join(', ')} changed since the proposal was made. Nothing was changed. Ask the agent for a new proposal.`;
};

/*
 * Approves the proposal the owner read, named by its `proposedAt` (NoteCleanupApproveSchema): every
 * change, or none. Refuses (409) a proposal that is not 'open'; one the agent replaced since the
 * owner read it (its `proposedAt` moved), with the proposal as it is now as `current`, still open,
 * so the owner never approves changes they were not shown; and a proposal whose touched notes
 * changed (see the header): the proposal is then marked 'refused', the refusal names the changed
 * notes and carries the proposal as `current`, and no note is touched.
 * Answers the proposal, 'approved', with each merge's `createdNoteId` set.
 * O(changes) queries in one transaction.
 */
export const approveCleanup = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<NoteResult<NoteCleanupView>> => {
  const parsed = parseInput(NoteCleanupApproveSchema, input ?? {});
  if (!parsed.ok) return parsed;
  const proposedAtRead = parsed.value.proposedAt.getTime();
  const outcome = await attempt(async () =>
    sequelize.transaction(
      async (
        transaction,
      ): Promise<
        | { kind: 'applied'; applied: Applied; view: NoteCleanupView }
        | { kind: 'refused'; view: NoteCleanupView; sentence: string }
      > => {
        const cleanup = await lockCleanup(userId, id, transaction);
        if (cleanup.status !== 'open') throw notOpen(cleanup);
        if (cleanup.proposedAt?.getTime() !== proposedAtRead) {
          throw new NoteError(
            'The agent replaced this proposal since you read it. Nothing was changed. Read the proposal again before you approve it.',
            'conflict',
            { current: await viewOfCleanup(cleanup, transaction) },
          );
        }
        const ids = noteIdsOfChanges(cleanup.changes).sort((first, second) => first - second);
        // the row locks that make the version comparison hold until the commit
        await Note.findAll({
          attributes: ['id'],
          where: { id: ids, userId },
          order: [['id', 'ASC']],
          lock: transaction.LOCK.UPDATE,
          transaction,
        });
        const now = await notesNow(userId, ids, transaction);
        const stale = staleIdsOf(now, cleanup.noteVersions);
        if (stale.length > 0) {
          const sentence = staleSentence(now.filter((note) => stale.includes(note.id)));
          const refused = await cleanup.update(
            { status: 'refused', refusal: sentence, decidedAt: new Date() },
            { transaction },
          );
          return { kind: 'refused', view: await viewOfCleanup(refused, transaction), sentence };
        }
        const applied = await applyChanges(cleanup, transaction);
        const approved = await cleanup.update(
          { status: 'approved', changes: applied.changes, decidedAt: new Date() },
          { transaction },
        );
        return { kind: 'applied', applied, view: await viewOfCleanup(approved, transaction) };
      },
    ),
  );
  if (!outcome.ok) return outcome;
  const { value } = outcome;
  publishCleanup(value.view, userId);
  if (value.kind === 'refused') {
    return fail(new NoteError(value.sentence, 'conflict', { current: value.view }));
  }
  publishNotes(value.applied.views);
  for (const { view, headerTokens, contentTokens } of value.applied.counted) {
    const stored = await storeNoteCounts(view, { headerTokens, contentTokens });
    if (!stored.ok) console.error(`Storing the counts of note ${view.id} failed`, stored.error);
  }
  return succeed(value.view);
};

const notOpen = (cleanup: NoteCleanup): NoteError =>
  new NoteError(
    cleanup.status === 'started'
      ? 'The agent has not proposed anything yet'
      : `This proposal was already ${cleanup.status}`,
    'conflict',
  );

/*
 * Rejects the proposal: it becomes 'rejected' and no note changes. Answers the proposal, whose
 * `sessionId` is the cleanup session the client opens. A proposal that is not 'open' is a 409.
 */
export const rejectCleanup = async (
  userId: number,
  id: number,
): Promise<NoteResult<NoteCleanupView>> => {
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const cleanup = await lockCleanup(userId, id, transaction);
      if (cleanup.status !== 'open') throw notOpen(cleanup);
      const rejected = await cleanup.update(
        { status: 'rejected', decidedAt: new Date() },
        { transaction },
      );
      return viewOfCleanup(rejected, transaction);
    }),
  );
  if (result.ok) publishCleanup(result.value, userId);
  return result;
};
