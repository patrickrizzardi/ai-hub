import { createHash } from 'node:crypto';
import type {
  LibraryChangeFields,
  LibraryChangeKind,
} from '../../../shared/validation/LibraryChange';

export const ITEM_TEXT_FIELD = {
  agent: 'definition',
  rule: 'content',
  runbook: 'content',
} as const;

export type EditableKind = keyof typeof ITEM_TEXT_FIELD;

export const isEditableKind = (kind: LibraryChangeKind): kind is EditableKind =>
  kind in ITEM_TEXT_FIELD;

const VERSION_LENGTH = 12;

export const textVersion = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, VERSION_LENGTH);

export const textVersionOf = (
  kind: LibraryChangeKind,
  fields: LibraryChangeFields,
): string | null => {
  if (!isEditableKind(kind)) return null;
  const text: unknown = Reflect.get(fields, ITEM_TEXT_FIELD[kind]);
  return typeof text === 'string' ? textVersion(text) : null;
};
