import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { describeFailure } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';
import { noteConflict, useCreateNote, useSaveNote } from '../api/queries';
import type { Note } from '../api/types';
import type { ConflictField, Side } from '../logic/conflict';
import { resolveConflict, withField } from '../logic/conflict';
import type { DraftErrors, DraftField, NoteDraft } from '../logic/draft';
import {
  draftFromNote,
  emptyDraft,
  issuesToErrors,
  prepareCreate,
  prepareUpdate,
  sameDraft,
  validateDraft,
} from '../logic/draft';
import type { ConflictState } from './ConflictPanel';

export type FormTarget =
  | { readonly kind: 'create'; readonly agentId: number | null }
  | { readonly kind: 'edit'; readonly note: Note };

export const fieldOrder: ReadonlyArray<DraftField> = [
  'agentId',
  'title',
  'readWhen',
  'body',
  'roleIds',
  'projectIds',
  'expiresAt',
];

export interface NoteForm {
  readonly editing: boolean;
  readonly draft: NoteDraft;
  readonly change: (next: Partial<NoteDraft>) => void;
  /** Errors shown now: none until the first submit, then the draft's own and the hub's. */
  readonly errors: DraftErrors;
  /** The failing fields, in the order the form shows them. */
  readonly failing: ReadonlyArray<DraftField>;
  /** The words of a refusal that is not about one field. */
  readonly failure: string | null;
  readonly conflict: ConflictState | null;
  /** The note the next save is made from. */
  readonly base: Note | null;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly summary: RefObject<HTMLDivElement | null>;
  readonly submit: () => void;
  readonly pick: (field: ConflictField, side: Side) => void;
}

/**
 * The form's state, apart from how it looks. The draft is copied from the note when the form opens
 * (Frontend Server State SOP: a refresh or a push never reaches what was typed). A save refused
 * with a 409 keeps the draft, merges what only the other side changed, and opens the conflict.
 */
export const useNoteForm = (
  target: FormTarget,
  onSaved: (note: Note, created: boolean) => void,
): NoteForm => {
  const [opened] = useState(() =>
    target.kind === 'edit' ? draftFromNote(target.note) : emptyDraft(target.agentId),
  );
  const [base, setBase] = useState<Note | null>(target.kind === 'edit' ? target.note : null);
  const [draft, setDraft] = useState<NoteDraft>(opened);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<DraftErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const summary = useRef<HTMLDivElement>(null);
  const create = useCreateNote();
  const save = useSaveNote();
  const pending = create.isPending || save.isPending;
  const editing = target.kind === 'edit';

  const errors: DraftErrors = submitted
    ? { ...validateDraft(draft, editing ? 'edit' : 'create'), ...serverErrors }
    : {};
  const failing = fieldOrder.filter((field) => errors[field] !== undefined);

  // only a new submit moves focus to the summary, not every keystroke after it
  useEffect(() => {
    if (submitted && failing.length > 0) {
      summary.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitted]);

  const change = (next: Partial<NoteDraft>): void => {
    setDraft((held) => ({ ...held, ...next }));
    setServerErrors({});
  };

  const refused = (error: ApiError): void => {
    const failed = describeFailure(error);
    setServerErrors(issuesToErrors(error.issues));
    setFailure(
      failed.kind === 'refused'
        ? `The hub refused it: ${failed.message}. Everything you typed is kept.`
        : `${failed.message} Everything you typed is kept.`,
    );
  };

  const openConflict = (saving: Note, sent: NoteDraft, current: Note): void => {
    const baseDraft = draftFromNote(saving);
    const theirs = draftFromNote(current);
    setConflict({
      yours: sent,
      base: baseDraft,
      theirs,
      baseVersion: saving.version,
      current,
      picks: {},
    });
    setBase(current);
    setDraft(resolveConflict(baseDraft, sent, theirs, {}));
    setServerErrors({});
  };

  const submit = (): void => {
    setSubmitted(true);
    setFailure(null);
    if (pending) {
      return;
    }
    if (base === null) {
      const prepared = prepareCreate(draft);
      if (prepared.ok) {
        create.mutate(prepared.body, {
          onSuccess: (note) => onSaved(note, true),
          onError: refused,
        });
      }
      return;
    }
    const prepared = prepareUpdate(draft, base, base.version);
    if (prepared.ok) {
      const sent = draft;
      save.mutate(
        { id: base.id, body: prepared.body },
        {
          onSuccess: (note) => onSaved(note, false),
          onError: (error) => {
            const current = noteConflict(error);
            if (current === null) {
              refused(error);
            } else {
              openConflict(base, sent, current);
            }
          },
        },
      );
    }
  };

  const pick = (field: ConflictField, side: Side): void => {
    if (conflict === null) {
      return;
    }
    setConflict({ ...conflict, picks: { ...conflict.picks, [field]: side } });
    setDraft((held) => withField(held, side === 'yours' ? conflict.yours : conflict.theirs, field));
  };

  return {
    editing,
    draft,
    change,
    errors,
    failing,
    failure,
    conflict,
    base,
    dirty: !sameDraft(draft, opened),
    pending,
    summary,
    submit,
    pick,
  };
};
