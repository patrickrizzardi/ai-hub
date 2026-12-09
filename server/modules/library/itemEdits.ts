import * as v from 'valibot';
import { applyTextEdits, textEditRefusalText } from '../../../shared/utils/textEdits';
import type {
  LibraryChangeFields,
  LibraryChangeProposal,
} from '../../../shared/validation/LibraryChange';
import { TextEditListSchema } from '../../../shared/validation/TextEdit';
import { conflict } from './changeKinds';
import { ITEM_TEXT_FIELD, isEditableKind, textVersion } from './itemText';
import type { EditableKind } from './itemText';

/*
 * Exact-text edits on a Library write (write_agent, write_rule, write_runbook): the item's long
 * text changed in part instead of given whole. The edits are resolved into the whole resulting text
 * when the change is proposed, so the request stores, folds, rebases and shows the full item as it
 * does for a write of the whole text. They apply to the item's stored text, or with onPending to the
 * pending request's proposed text, and only when the caller's `version` (a hash of that text, shown
 * by read_agent, read_rule, read_runbook and read_library_change) is still the text's.
 */

export interface EditsGiven {
  kind: EditableKind;
  // the text the edits start from, and whose it is for the words ("the runbook", "change 7")
  text: string;
  whose: string;
  // where to read the version again
  readWith: string;
  // the whole text, when the call also gave it
  wholeText: string | undefined;
  version: string;
  edits: unknown;
}

export type EditsResolved = { ok: true; text: string } | { ok: false; message: string };

const refuse = (message: string): EditsResolved => ({ ok: false, message });

/*
 * The text the edits make, or the refusal's words: both the whole text and edits, a version that is
 * not the text's now, an edit list the schema refuses, and the first edit that matches nowhere or
 * more than once without replaceAll (named by position and count). Pure. O(edits * text).
 */
export const resolveItemEdits = ({
  kind,
  text,
  whose,
  readWith,
  wholeText,
  version,
  edits,
}: EditsGiven): EditsResolved => {
  const field = ITEM_TEXT_FIELD[kind];
  if (wholeText !== undefined) {
    return refuse(
      `Give ${field} or edits, not both: ${field} replaces the whole text, edits change part of it. Nothing was filed.`,
    );
  }
  const current = textVersion(text);
  if (version !== current) {
    return refuse(
      `The ${field} of ${whose} changed since you read it: your edits are of version ${version}, and it is now version ${current}. Read it again (${readWith}) and make your edits again. Nothing was filed.`,
    );
  }
  const parsed = v.safeParse(TextEditListSchema, edits);
  if (!parsed.success) {
    return refuse(`edits: ${parsed.issues.map(({ message }) => message).join('; ')}`);
  }
  const edited = applyTextEdits(text, parsed.output);
  if (edited.ok) return { ok: true, text: edited.value };
  return refuse(
    `edits.${edited.refusal.index}.oldText: ${textEditRefusalText(edited.refusal, ` in the ${field} of ${whose}`)}. Nothing was filed.`,
  );
};

interface Pending {
  id: number;
  proposed: LibraryChangeFields;
}

/*
 * The proposal with its edits resolved into the whole text, or the proposal as it is when it has
 * none. `base` is the item now (null for a create, which has nothing to edit) and `card` the item's
 * pending request. Throws the refusal as a conflict.
 */
export const withEditsApplied = (
  proposal: LibraryChangeProposal,
  base: LibraryChangeFields | null,
  card: Pending | null,
): LibraryChangeProposal => {
  const { textEdits, kind } = proposal;
  if (textEdits === undefined) return proposal;
  if (!isEditableKind(kind)) {
    throw conflict(
      `Edits change an agent's definition or a rule's or runbook's content, not a ${kind}.`,
    );
  }
  if (base === null) {
    throw conflict(
      `There is no ${kind} to edit yet: give the whole ${ITEM_TEXT_FIELD[kind]} for a new one.`,
    );
  }
  const field = ITEM_TEXT_FIELD[kind];
  const onCard = proposal.onPending !== undefined && card?.id === proposal.onPending;
  const source = onCard ? card.proposed : base;
  const text: unknown = Reflect.get(source, field);
  if (typeof text !== 'string') throw conflict(`The ${kind} has no ${field} to edit.`);
  const whole: unknown = Reflect.get(proposal.fields, field);
  const resolved = resolveItemEdits({
    kind,
    text,
    whose: onCard ? `change ${card.id}` : `the ${kind}`,
    readWith: onCard ? 'read_library_change' : `read_${kind}`,
    wholeText: typeof whole === 'string' ? whole : undefined,
    version: textEdits.version,
    edits: textEdits.edits,
  });
  if (!resolved.ok) throw conflict(resolved.message);
  return {
    ...proposal,
    textEdits: undefined,
    fields: { ...proposal.fields, [field]: resolved.text },
  } as LibraryChangeProposal;
};
