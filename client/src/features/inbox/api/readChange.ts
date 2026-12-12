import { ChangeReachSchema } from '@shared/validation/ChangeReach';
import type { ChangeReach } from '@shared/validation/ChangeReach';
import {
  AgentChangeFieldsSchema,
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

/*
 * An agent request filed before agents had a default watch and a read access stores neither in its
 * `base` and `proposed`; the hub still sends them that way (hub-tools.test.ts, "a pending request
 * whose base predates a library field"), and the page shows the row as unchanged. So those two
 * fields may be absent there, and no other.
 */
const StoredAgentFieldsSchema = v.partial(AgentChangeFieldsSchema, ['defaultWatch', 'boardScope']);
const [agentDetailSchema, ...otherDetailSchemas] = LibraryChangeDetailSchema.options;
const StoredDetailSchema = v.variant('kind', [
  v.object({
    ...agentDetailSchema.entries,
    base: v.nullable(StoredAgentFieldsSchema),
    proposed: StoredAgentFieldsSchema,
  }),
  ...otherDetailSchemas,
]);

const readAs = <Output>(schema: v.GenericSchema, body: unknown): Output => {
  const result = v.safeParse(schema, body);
  const [issue] = result.issues ?? [];
  if (issue !== undefined) {
    throw new UnreadableChangeError(issue);
  }
  // the body as it arrived, not the parse's copy: the schema checks, it does not reshape
  return body as Output;
};

/** O(entries) time: the list GET's body as entries, or an UnreadableChangeError naming the failing field. */
export const readEntries = (body: unknown): Array<LibraryChangeEntry> =>
  readAs<Array<LibraryChangeEntry>>(v.array(LibraryChangeEntrySchema), body);

/** One entry as the hub answered it, or an UnreadableChangeError naming the failing field. */
export const readEntry = (body: unknown): LibraryChangeEntry =>
  readAs<LibraryChangeEntry>(LibraryChangeEntrySchema, body);

/** One request whole as the hub answered it, or an UnreadableChangeError naming the failing field. */
export const readDetail = (body: unknown): LibraryChangeDetail =>
  readAs<LibraryChangeDetail>(StoredDetailSchema, body);

/** Who a change reaches as the hub answered it, or an UnreadableChangeError naming the failing field. */
export const readReach = (body: unknown): ChangeReach =>
  readAs<ChangeReach>(ChangeReachSchema, body);
