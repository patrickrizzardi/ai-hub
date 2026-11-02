import * as v from 'valibot';
import { normalizeMarkdown } from '../utils/libraryText';

/*
 * The fields a rule and a runbook share when a user saves one. Validation and normalization run
 * here, in one schema, so the saved text is the injected text and no save path can skip either.
 * The limits match the varchar(255) the columns are.
 */

const singleLine = v.regex(/^[^\n\r]*$/, 'Must be a single line');

export const LibraryNameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(120),
  singleLine,
);

// A one-line description that may be left empty: a project's, where '' is no description.
export const OptionalDescriptionSchema = v.pipe(v.string(), v.trim(), v.maxLength(255), singleLine);

export const LibraryDescriptionSchema = v.pipe(OptionalDescriptionSchema, v.minLength(1));

// Normalized before the length check, so content that is only whitespace is rejected as empty.
export const LibraryContentSchema = v.pipe(
  v.string(),
  v.transform(normalizeMarkdown),
  v.minLength(1),
);
