import type { LibraryChangeEntry } from '../../../shared/validation/LibraryChange';
import { authorNames } from './changeAuthors';
import { findEntry, publishChange } from './changeRead';
import { cardReplaced } from './cardReplaced';
import type { CardReplacedNotice } from './cardReplaced';
import { cardReturned } from './cardReturned';
import { LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';

/*
 * What a proposal of a Library change answers with (changePropose.ts): the transaction's outcome
 * (Filed) and, once it has committed, what is published and told and what the proposer is handed
 * (Proposed, publishFiled), or the refusal when the card was sent back to its authors.
 */

export interface TextNote {
  how: 'editsOnPending' | 'wholeTextOverEdit';
  field: string;
}

/*
 * The new request, or the card the proposal was folded into (foldedInto, with the names of every
 * agent that wrote to it), and the earlier request of the same job's it replaced, if any, with the
 * names of the agents other than the proposer whose text on it was replaced (replacedAuthors).
 */
export interface Proposed {
  entry: LibraryChangeEntry;
  textNote: TextNote | null;
  replaced: Array<number>;
  replacedAuthors: Array<string>;
  foldedInto: number | null;
  authors: Array<string>;
}

// A proposal refused because the pending card no longer applies to its item: the card was marked
// (clash) and stays pending, and its authors are to be asked to redo it by the caller (sessions/
// hubLibraryWrite.ts), which tells their sessions. A conflict to the agent that proposed.
export class CardReturnedError extends LibraryError {
  override readonly name = 'CardReturnedError';
  readonly changeId: number;

  constructor(message: string, changeId: number) {
    super(message, 'conflict');
    this.changeId = changeId;
  }
}

// The transaction's outcome: a card written to or made, or a card sent back to its authors.
export type Filed =
  | {
      id: number;
      replaced: Array<number>;
      foldedInto: number | null;
      // a request replaced by a revision: its authors are told after the commit
      told?: CardReplacedNotice;
      // the agents other than the proposer whose text on the replaced request is gone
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
  // read after the commit: the authors it names include the one this proposal just added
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
