import * as v from 'valibot';
import { normalizeMarkdown } from '../utils/libraryText';
import { POSITIVE_INTEGER_PATTERN } from '../utils/patterns';

/*
 * The fields a rule and a runbook share when a user saves one. Validation and normalization run
 * here, in one schema, so the saved text is the injected text and no save path can skip either.
 * The limits match the varchar(255) the columns are.
 */

export const LIBRARY_NAME_MAX = 120;
export const LIBRARY_DESCRIPTION_MAX = 255;

export const singleLine = v.regex(/^[^\n\r]*$/, 'Must be a single line');

export const LibraryNameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(LIBRARY_NAME_MAX),
  singleLine,
);

// A one-line description that may be left empty: a project's, where '' is no description.
export const OptionalDescriptionSchema = v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(LIBRARY_DESCRIPTION_MAX),
  singleLine,
);

export const LibraryDescriptionSchema = v.pipe(OptionalDescriptionSchema, v.minLength(1));

// Normalized before the length check, so content that is only whitespace is rejected as empty.
export const LibraryContentSchema = v.pipe(
  v.string(),
  v.transform(normalizeMarkdown),
  v.minLength(1),
);

/*
 * The project a rule or runbook belongs to, or null for a global one. A global item reaches an
 * agent only when it is attached (by hand, or through a role the agent has not excluded). A
 * project item reaches every session in its project, of any agent, with no attachment, and no
 * other session; its trigger works as usual within those sessions. A project item takes no roles
 * and cannot be attached to, or excluded from, an agent: the server refuses each with a message
 * (409), and refuses making an item a project item while an agent still has it by hand or excludes
 * it. The project must be the caller's own (404 otherwise). Deleting the project deletes its items.
 */
export const ItemProjectSchema = v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1)));

/*
 * The `projectId` query of GET /rules and GET /runbooks: a project's id lists that project's items,
 * `none` lists the global items, and leaving it out lists every item. An id that is not one of the
 * caller's projects lists nothing.
 */
export const ItemProjectQuerySchema = v.object({
  projectId: v.optional(
    v.union([
      v.pipe(
        v.literal('none'),
        v.transform((): null => null),
      ),
      v.pipe(
        v.string(),
        v.regex(POSITIVE_INTEGER_PATTERN, 'Must be a project id or "none"'),
        v.transform(Number),
        v.safeInteger(),
      ),
    ]),
  ),
});
