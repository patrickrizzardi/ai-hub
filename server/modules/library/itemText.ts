import { createHash } from 'node:crypto';
import type {
  LibraryChangeFields,
  LibraryChangeKind,
} from '../../../shared/validation/LibraryChange';

/*
 * The long text of the items whose writes take exact-text edits, and its version: a hash of the
 * text, shown by the read tools and required with edits (itemEdits.ts). Kept free of the change
 * request code so the read tools can import it.
 */

// the long text each editable kind has, the one `edits` change
export const ITEM_TEXT_FIELD = {
  agent: 'definition',
  rule: 'content',
  runbook: 'content',
} as const;

export type EditableKind = keyof typeof ITEM_TEXT_FIELD;

export const isEditableKind = (kind: LibraryChangeKind): kind is EditableKind =>
  kind in ITEM_TEXT_FIELD;

const VERSION_LENGTH = 12;

// A short name for exactly this text, equal for equal texts. O(text).
export const textVersion = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, VERSION_LENGTH);

// The version of an item's or a request's long text, for a read tool to show; null for a kind
// that has no edits.
export const textVersionOf = (
  kind: LibraryChangeKind,
  fields: LibraryChangeFields,
): string | null => {
  if (!isEditableKind(kind)) return null;
  const text: unknown = Reflect.get(fields, ITEM_TEXT_FIELD[kind]);
  return typeof text === 'string' ? textVersion(text) : null;
};
