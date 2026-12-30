import type { LibraryChangeEntry } from '../../../shared/validation/LibraryChange';
import { authorNames } from './changeAuthors';
import { findEntry, publishChange } from './changeRead';
import { cardReplaced } from './cardReplaced';
import type { CardReplacedNotice } from './cardReplaced';
import { cardReturned } from './cardReturned';
import { LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';

export interface TextNote {
  how: 'editsOnPending' | 'wholeTextOverEdit';
  field: string;
}

export interface Proposed {
  entry: LibraryChangeEntry;
  textNote: TextNote | null;
  replaced: Array<number>;
  replacedAuthors: Array<string>;
  foldedInto: number | null;
  authors: Array<string>;
}

export class CardReturnedError extends LibraryError {
  override readonly name = 'CardReturnedError';
  readonly changeId: number;

  constructor(message: string, changeId: number) {
    super(message, 'conflict');
    this.changeId = changeId;
  }
}

export type Filed =
  | {
      id: number;
      replaced: Array<number>;
      foldedInto: number | null;
      told?: CardReplacedNotice;
      replacedAuthors?: Array<string>;
      textNote?: TextNote;
    }
  | { returned: number; text: string };

export const publishFiled = async (userId: number, filed: Filed): Promise<Proposed> => {
  if ('returned' in filed) {
    await publishChange(userId, filed.returned);
    await cardReturned(userId, filed.returned);
    throw new CardReturnedError(filed.text, filed.returned);
  }
  const entry = await findEntry(userId, filed.id);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'libraryChange', row: entry });
  for (const old of filed.replaced) await publishChange(userId, old);
  if (filed.told !== undefined) await cardReplaced(userId, filed.told);
  const named = filed.foldedInto ?? (filed.told === undefined ? null : filed.id);
  const authors = named === null ? [] : await authorNames(userId, named);
  return {
    entry,
    replaced: filed.replaced,
    replacedAuthors: filed.replacedAuthors ?? [],
    textNote: filed.textNote ?? null,
    foldedInto: filed.foldedInto,
    authors,
  };
};
