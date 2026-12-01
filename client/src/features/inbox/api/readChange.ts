import {
  LibraryChangeDetailSchema,
  LibraryChangeEntrySchema,
} from '@shared/validation/LibraryChange';
import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';
import * as v from 'valibot';

import { ApiError } from '../../library/api/http';

/** Status of an answer that arrived whole (2xx) but that this page cannot read. */
const UNREADABLE_ANSWER_STATUS = 200;

/**
 * Thrown when the hub's answer for a Library change breaks the shared schema, the way a hub older
 * than this page does. Names the first field that fails.
 */
export class UnreadableChangeError extends ApiError {
  constructor(issue: v.BaseIssue<unknown>) {
    super(
      UNREADABLE_ANSWER_STATUS,
      `The hub sent an Inbox entry this page can't read: ${v.getDotPath(issue) ?? 'the answer itself'} (${issue.message}). The server may be older than this page; reload after it restarts.`,
    );
  }
}

const readAs = <Schema extends v.GenericSchema>(
  schema: Schema,
  body: unknown,
): v.InferOutput<Schema> => {
  const result = v.safeParse(schema, body);
  const [issue] = result.issues ?? [];
  if (issue !== undefined) {
    throw new UnreadableChangeError(issue);
  }
  // the body as it arrived, not the parse's copy: the schema checks, it does not reshape
  return body;
};

/** O(entries) time: the list GET's body as entries, or an UnreadableChangeError naming the failing field. */
export const readEntries = (body: unknown): Array<LibraryChangeEntry> =>
  readAs(v.array(LibraryChangeEntrySchema), body);

/** One request whole as the hub answered it, or an UnreadableChangeError naming the failing field. */
export const readDetail = (body: unknown): LibraryChangeDetail =>
  readAs(LibraryChangeDetailSchema, body);
