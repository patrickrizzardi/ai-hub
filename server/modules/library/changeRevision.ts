import type { Transaction } from 'sequelize';
import type LibraryChange from '../../database/models/LibraryChange';
import type {
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeProposal,
} from '../../../shared/validation/LibraryChange';
import { storedAuthorsOf } from './changeAuthors';
import type { StoredAuthor } from './changeAuthors';
import { ownContribution } from './changeFold';
import type { TextNote } from './changeFiled';
import { ITEM_TEXT_FIELD, isEditableKind } from './itemText';
import { sameJobAuthors } from './sameJob';
import type { Proposer } from './changePropose';

export interface Revision {
  authors: Array<StoredAuthor>;
  sameJob: ReadonlySet<number>;
}

export const revisionOf = async ({
  userId,
  proposer,
  proposal,
  card,
  transaction,
}: {
  userId: number;
  proposer: Proposer;
  proposal: LibraryChangeProposal;
  card: LibraryChange;
  transaction: Transaction;
}): Promise<Revision> => {
  const authors = await storedAuthorsOf(userId, card.id, transaction);
  const sameJob =
    proposal.onPending === undefined && card.clash === null
      ? await sameJobAuthors(userId, proposer, authors, transaction)
      : new Set<number>();
  return { authors, sameJob };
};

export const editsStart = async (
  {
    userId,
    proposer,
    transaction,
  }: { userId: number; proposer: Proposer; transaction: Transaction },
  {
    asked,
    base,
    card,
  }: { asked: LibraryChangeProposal; base: LibraryChangeFields | null; card: LibraryChange | null },
): Promise<{
  revision: Revision | null;
  own: { id: number; proposed: LibraryChangeFields } | null;
}> => {
  if (card === null || asked.textEdits === undefined) return { revision: null, own: null };
  const revision = await revisionOf({ userId, proposer, proposal: asked, card, transaction });
  if (revision.sameJob.size === 0 || base === null) return { revision, own: null };
  const own = await ownContribution(
    { userId, kind: asked.kind, targetId: asked.targetId, transaction },
    { card, ...revision },
    base,
  );
  return { revision, own };
};

const textFieldOf = (kind: LibraryChangeKind): string | null =>
  isEditableKind(kind) ? ITEM_TEXT_FIELD[kind] : null;

export const textNoteFor = (
  proposal: LibraryChangeProposal,
  authors: ReadonlyArray<StoredAuthor>,
  sameJob: ReadonlySet<number>,
  editedOnOwn: boolean,
): { textNote?: TextNote } => {
  const note = textNoteOf(
    proposal,
    authors.filter((_author, position) => sameJob.has(position)),
    editedOnOwn,
  );
  return note === null ? {} : { textNote: note };
};

const textNoteOf = (
  { kind, fields }: { kind: LibraryChangeKind; fields: Record<string, unknown> },
  replaced: ReadonlyArray<StoredAuthor>,
  editedOnOwn: boolean,
): TextNote | null => {
  const field = textFieldOf(kind);
  if (field === null) return null;
  if (editedOnOwn) return { how: 'editsOnPending', field };
  const whole: unknown = fields[field];
  if (typeof whole !== 'string') return null;
  const heldAnEdit = replaced.some(({ entry }) => {
    if (entry === null || entry.base === null) return false;
    const held: unknown = Reflect.get(entry.proposed, field);
    return held !== Reflect.get(entry.base, field) && held !== whole;
  });
  return heldAnEdit ? { how: 'wholeTextOverEdit', field } : null;
};
