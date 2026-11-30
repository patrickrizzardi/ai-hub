import { Op, literal } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Note from '../../database/models/Note';
import NoteRole from '../../database/models/NoteRole';
import Project from '../../database/models/Project';
import Role from '../../database/models/Role';
import {
  NOTE_PAGE_MAX,
  NoteInputSchema,
  NoteListQuerySchema,
  NoteUpdateSchema,
} from '../../../shared/validation/Note';
import type {
  NoteAttributes,
  NoteInput,
  NotePage,
  NoteUpdate,
  NoteView,
} from '../../../shared/validation/Note';
import { publishRowUpdated } from '../library/rowUpdated';
import { attempt, invalidField, NoteError, noSuchNote, parseInput } from './errors';
import type { NoteResult } from './errors';

/*
 * A user's notes (shared/validation/Note.ts): every way the owner reads and writes them. Every
 * function takes the caller's userId and filters on it, so a note that belongs to someone else is
 * a 'notFound', the same as one that does not exist. Every function answers a NoteResult
 * (errors.ts): nothing is thrown past this module.
 *
 * Input is validated and normalized through the shared schema (markdown whitespace, single-line
 * title and readWhen), so what is stored is what is sent. A write returns the note at once with
 * the counts of any text it changed null; the count worker (notes/counts.ts) fills them in and
 * pushes the fresh row. Every write publishes the note as a 'rowUpdated' message to its owner, so
 * the owner's other open clients follow (the writing client already has the row in the answer).
 *
 * Every write runs in a transaction that locks the note's row first, so two writes of one note
 * wait for each other, and an update made on a version other than the current one is refused with
 * a 'conflict' that carries the current note. `version` rises by one with every write that
 * changes the row; a retried archive or restore that finds the note already there changes
 * nothing and answers the note as it is. A note's owner agent never changes. Notes are never
 * deleted here: archiving is how they leave, and the owner can restore them.
 */

const options = (transaction: Transaction | undefined): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

const idsOf = (rows: ReadonlyArray<{ id: number }>): Array<number> => rows.map((row) => row.id);

// The notes with the ids of their roles, the shape the API returns. One query for the whole list.
export const viewsOfNotes = async (
  rows: ReadonlyArray<Note>,
  transaction?: Transaction,
): Promise<Array<NoteView>> =>
  viewsOfAttributes(
    rows.map((row) => row.get({ plain: true })),
    transaction,
  );

// The same for notes already read as plain attributes (the audience query's rows).
export const viewsOfAttributes = async (
  rows: ReadonlyArray<NoteAttributes>,
  transaction?: Transaction,
): Promise<Array<NoteView>> => {
  if (rows.length === 0) return [];
  const links = await NoteRole.findAll({
    where: { noteId: idsOf(rows) },
    ...options(transaction),
  });
  return rows.map((row) => ({
    ...row,
    roleIds: links
      .filter((link) => link.noteId === row.id)
      .map((link) => link.roleId)
      .sort((first, second) => first - second),
  }));
};

const viewOfNote = async (row: Note, transaction?: Transaction): Promise<NoteView> => {
  const [view] = await viewsOfNotes([row], transaction);
  if (view === undefined) throw noSuchNote();
  return view;
};

// Sent after a write committed, to each note's owner's open clients; a push never fails the write
// (library/rowUpdated.ts).
export const publishNotes = (views: ReadonlyArray<NoteView>): void => {
  for (const view of views) {
    publishRowUpdated(view.userId, { type: 'rowUpdated', kind: 'note', row: view });
  }
};

const lockNote = async (userId: number, id: number, transaction: Transaction): Promise<Note> => {
  const row = await Note.findOne({
    where: { id, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (row === null) throw noSuchNote();
  return row;
};

// Refuses (400) a project, agent or role that is not the user's, naming the field.
const assertOwned = async (
  userId: number,
  refs: { agentId?: number; projectId: number | null; roleIds: ReadonlyArray<number> },
  transaction: Transaction,
): Promise<void> => {
  if (refs.agentId !== undefined) {
    const agents = await Agent.count({ where: { id: refs.agentId, userId }, transaction });
    if (agents === 0) throw invalidField('agentId', 'No such agent');
  }
  if (refs.projectId !== null) {
    const projects = await Project.count({ where: { id: refs.projectId, userId }, transaction });
    if (projects === 0) throw invalidField('projectId', 'No such project');
  }
  if (refs.roleIds.length > 0) {
    const roles = await Role.count({ where: { id: [...refs.roleIds], userId }, transaction });
    if (roles !== refs.roleIds.length) throw invalidField('roleIds', 'No such role');
  }
};

// Replaces the note's roles with these (already owned) ones.
const replaceRoles = async (
  userId: number,
  noteId: number,
  roleIds: ReadonlyArray<number>,
  transaction: Transaction,
): Promise<void> => {
  await NoteRole.destroy({ where: { noteId }, transaction });
  await NoteRole.bulkCreate(
    roleIds.map((roleId) => ({ noteId, roleId, userId })),
    { transaction },
  );
};

const raiseVersion = literal('"version" + 1');

/*
 * Makes a note for one of the user's agents: a fixed number of queries in one transaction (the
 * role links go in as one insert); the note starts at version 1 with its counts null.
 */
export const createNote = async (userId: number, input: unknown): Promise<NoteResult<NoteView>> => {
  const parsed = parseInput(NoteInputSchema, input);
  if (!parsed.ok) return parsed;
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) =>
      createNoteInTransaction(userId, parsed.value, transaction),
    ),
  );
  if (result.ok) publishNotes([result.value]);
  return result;
};

/*
 * The write of createNote inside the caller's transaction, for a caller that makes several note
 * writes stand or fall together (notes/cleanups.ts). It takes the input already parsed (NoteInput),
 * throws a NoteError to abandon the transaction, and publishes nothing: the caller publishes the
 * views once its transaction has committed (publishNotes).
 */
export const createNoteInTransaction = async (
  userId: number,
  input: NoteInput,
  transaction: Transaction,
): Promise<NoteView> => {
  const { roleIds, ...fields } = input;
  await assertOwned(userId, { ...fields, roleIds }, transaction);
  const created = await Note.create(
    { ...fields, userId, lastConfirmedAt: new Date() },
    { transaction },
  );
  await replaceRoles(userId, created.id, roleIds, transaction);
  return viewOfNote(created, transaction);
};

/*
 * Replaces a note's text, share, trigger and roles, from the version the caller read. A version
 * that is not the note's current one is refused with a 'conflict' that names both versions and
 * carries the note as it is. The write counts as confirming the text (lastConfirmedAt).
 */
export const updateNote = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<NoteResult<NoteView>> => {
  const parsed = parseInput(NoteUpdateSchema, input);
  if (!parsed.ok) return parsed;
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) =>
      updateNoteInTransaction(userId, id, parsed.value, transaction),
    ),
  );
  if (result.ok) publishNotes([result.value]);
  return result;
};

// The write of updateNote inside the caller's transaction (see createNoteInTransaction).
export const updateNoteInTransaction = async (
  userId: number,
  id: number,
  input: NoteUpdate,
  transaction: Transaction,
): Promise<NoteView> => {
  const { roleIds, version, projectId, expiresAt, ...fields } = input;
  const current = await lockNote(userId, id, transaction);
  if (current.version !== version) {
    throw new NoteError(
      `This note changed since you read it: your edit is of version ${version}, and it is now version ${current.version}. Reload it and make your edit again.`,
      'conflict',
      { current: await viewOfNote(current, transaction) },
    );
  }
  const nextProjectId = projectId === undefined ? current.projectId : projectId;
  await assertOwned(userId, { projectId: nextProjectId, roleIds }, transaction);
  const [, [updated]] = await Note.update(
    {
      ...fields,
      projectId: nextProjectId,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      lastConfirmedAt: new Date(),
      version: raiseVersion,
    },
    { where: { id, userId }, returning: true, transaction },
  );
  if (updated === undefined) throw noSuchNote();
  await replaceRoles(userId, id, roleIds, transaction);
  return viewOfNote(updated, transaction);
};

/*
 * Archives a note: it reaches no session and the expiry pass leaves it alone. A note that is
 * already archived is answered as it is, with no write, so a retry changes nothing.
 */
export const archiveNote = async (userId: number, id: number): Promise<NoteResult<NoteView>> => {
  const changed: { view: NoteView | null } = { view: null };
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const archived = await archiveNoteInTransaction(userId, id, transaction);
      if (archived.written) changed.view = archived.view;
      return archived.view;
    }),
  );
  if (changed.view !== null) publishNotes([changed.view]);
  return result;
};

/*
 * The write of archiveNote inside the caller's transaction (see createNoteInTransaction).
 * `written` is false for a note that was archived already, which changes nothing.
 */
export const archiveNoteInTransaction = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<{ view: NoteView; written: boolean }> => {
  const current = await lockNote(userId, id, transaction);
  if (current.archivedAt !== null) {
    return { view: await viewOfNote(current, transaction), written: false };
  }
  const [, [updated]] = await Note.update(
    { archivedAt: new Date(), version: raiseVersion },
    { where: { id, userId }, returning: true, transaction },
  );
  if (updated === undefined) throw noSuchNote();
  return { view: await viewOfNote(updated, transaction), written: true };
};

/*
 * Restores an archived note. A note the expiry pass archived is restored with its expiry cleared,
 * because one that is still in the past would be archived again at the next pass; the answer shows
 * expiresAt null, and the owner sets a new date with an update. A note that is not archived is
 * answered as it is, with no write.
 */
export const restoreNote = async (userId: number, id: number): Promise<NoteResult<NoteView>> => {
  const changed: { view: NoteView | null } = { view: null };
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const current = await lockNote(userId, id, transaction);
      if (current.archivedAt === null) return viewOfNote(current, transaction);
      const passed = current.expiresAt !== null && current.expiresAt.getTime() <= Date.now();
      const [, [updated]] = await Note.update(
        {
          archivedAt: null,
          ...(passed ? { expiresAt: null } : {}),
          version: raiseVersion,
        },
        { where: { id, userId }, returning: true, transaction },
      );
      if (updated === undefined) throw noSuchNote();
      changed.view = await viewOfNote(updated, transaction);
      return changed.view;
    }),
  );
  if (changed.view !== null) publishNotes([changed.view]);
  return result;
};

export const findNote = async (userId: number, id: number): Promise<NoteResult<NoteView>> =>
  attempt(async () => {
    const row = await Note.findOne({ where: { id, userId } });
    if (row === null) throw noSuchNote();
    return viewOfNote(row);
  });

/*
 * One page of the caller's notes, newest first (highest id), narrowed by the query (Note.ts
 * NoteListQuerySchema): an agent, a project or the global ones, and the live notes (the default),
 * the archived ones or both. `before` and `limit` page it by id, as the secrets log is paged; the
 * page's `nextBefore` is the id to ask for the next one, null on the last. Reads one note more than
 * the page to know whether another page exists: O(limit) rows and queries per page.
 */
export const findNotes = async (userId: number, query: unknown): Promise<NoteResult<NotePage>> => {
  const parsed = parseInput(NoteListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { agentId, projectId, state, before, limit } = parsed.value;
  const where: WhereOptions<NoteAttributes> = {
    userId,
    ...(agentId === undefined ? {} : { agentId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(before === undefined ? {} : { id: { [Op.lt]: before } }),
    ...(state === 'all' ? {} : { archivedAt: state === 'active' ? null : { [Op.ne]: null } }),
  };
  return attempt(async () => {
    const rows = await Note.findAll({ where, order: [['id', 'DESC']], limit: limit + 1 });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      notes: await viewsOfNotes(page),
      nextBefore: rows.length > limit && last !== undefined ? last.id : null,
    };
  });
};

/*
 * Every note findNotes would list, for a caller inside the hub that needs them all (an agent's
 * archived notes): follows `nextBefore` page by page. O(n) rows in O(n / NOTE_PAGE_MAX) queries.
 */
export const findEveryNote = async (
  userId: number,
  query: Record<string, string>,
): Promise<NoteResult<Array<NoteView>>> => {
  const notes: Array<NoteView> = [];
  let before: string | undefined = undefined;
  do {
    const page = await findNotes(userId, {
      ...query,
      limit: String(NOTE_PAGE_MAX),
      ...(before === undefined ? {} : { before }),
    });
    if (!page.ok) return page;
    notes.push(...page.value.notes);
    before = page.value.nextBefore === null ? undefined : String(page.value.nextBefore);
  } while (before !== undefined);
  return { ok: true, value: notes };
};

/*
 * Records that the owner agent still stands by the note's text, as reading it does (lastConfirmedAt
 * becomes now), and answers the note. The text, the version and updatedAt stay as they are, so a
 * confirmation never makes a concurrent editor's version out of date. One statement, no lock: it
 * writes a single timestamp, and the latest confirmation wins. The note is the user's, archived or
 * not; an agent's access to it is the caller's to check (the audience).
 */
export const confirmNote = async (userId: number, id: number): Promise<NoteResult<NoteView>> => {
  const result = await attempt(async () => {
    const [, [updated]] = await Note.update(
      { lastConfirmedAt: new Date() },
      { where: { id, userId }, returning: true, silent: true },
    );
    if (updated === undefined) throw noSuchNote();
    return viewOfNote(updated);
  });
  if (result.ok) publishNotes([result.value]);
  return result;
};
