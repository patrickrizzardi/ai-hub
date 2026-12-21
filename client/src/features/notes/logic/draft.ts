import type { NoteShare, NoteTrigger } from '@shared/validation/Note';
import {
  NOTE_BODY_MAX,
  NOTE_READ_WHEN_MAX,
  NOTE_READ_WHEN_PREFIX,
  NOTE_TITLE_MAX,
} from '@shared/validation/Note';

import type { Note, NoteCreateBody, NoteUpdateBody } from '../api/types';

/*
 * The form's draft: what the owner has typed, apart from the note the server holds (Frontend Server
 * State SOP). It is copied from the note when the form opens, and a revalidation of the list never
 * touches it. The server still decides: these checks give fast feedback, and a refusal from the hub
 * is shown under the field it names (`issuesToErrors`).
 */

export interface NoteDraft {
  /** The owning agent; chosen on create, fixed on edit. */
  readonly agentId: number | null;
  readonly title: string;
  /** The Read when line without its fixed prefix: the field holds only what follows it. */
  readonly readWhenText: string;
  readonly body: string;
  readonly share: NoteShare;
  readonly roleIds: ReadonlyArray<number>;
  /** Empty: every project. */
  readonly projectIds: ReadonlyArray<number>;
  /** A day as the date field holds it (YYYY-MM-DD), or '' for no expiry. */
  readonly expiresOn: string;
  readonly trigger: NoteTrigger;
}

export type DraftField =
  'agentId' | 'title' | 'readWhen' | 'body' | 'roleIds' | 'projectIds' | 'expiresAt';

export type DraftErrors = Partial<Record<DraftField, string>>;

export const fieldLabels: Record<DraftField, string> = {
  agentId: 'Agent',
  title: 'Title',
  readWhen: 'Read when line',
  body: 'Body',
  roleIds: 'Shared with',
  projectIds: 'Where',
  expiresAt: 'Expires',
};

/** The words every Read when line starts with, and the space after them. */
export const READ_WHEN_LEAD = `${NOTE_READ_WHEN_PREFIX} `;

export const emptyDraft = (agentId: number | null = null): NoteDraft => ({
  agentId,
  title: '',
  readWhenText: '',
  body: '',
  share: 'none',
  roleIds: [],
  projectIds: [],
  expiresOn: '',
  trigger: 'RELEVANCE',
});

/**
 * What follows the prefix in a stored line. A line that does not start with the prefix (the hub
 * refuses one, but an old row is not trusted) is kept whole, so no text is lost on open.
 */
export const readWhenTextOf = (line: string): string =>
  line.startsWith(NOTE_READ_WHEN_PREFIX)
    ? line.slice(NOTE_READ_WHEN_PREFIX.length).trimStart()
    : line;

/**
 * What the field keeps of what was typed or pasted: text that brings its own "Read when" loses that
 * duplicate, so the prefix can never be doubled. Matched ignoring case, since the prefix is put back
 * in its own spelling.
 */
// A whole word: "read whenever it fails" is text that happens to start with the same letters.
const ownPrefix = /^read when(?![\p{L}\p{N}])/iu;

export const withoutPrefix = (typed: string): string => {
  const lead = typed.trimStart();
  const own = ownPrefix.exec(lead);
  return own === null ? lead : lead.slice(own[0].length).trimStart();
};

/** The whole line as stored: the prefix and what follows it. */
export const readWhenLine = (draft: Pick<NoteDraft, 'readWhenText'>): string =>
  `${READ_WHEN_LEAD}${draft.readWhenText.trim()}`;

/** The counter's figure: the whole line, the two prefix words included (the hub's 300 counts them). */
export const readWhenLength = (draft: Pick<NoteDraft, 'readWhenText'>): number =>
  READ_WHEN_LEAD.length + draft.readWhenText.length;

/** A rough count for the body's hint: about four characters to a token. */
export const approximateTokens = (text: string): number => Math.ceil(text.length / 4);

const pad = (figure: number): string => String(figure).padStart(2, '0');

/** The local calendar day of an ISO time, as a date field holds it. */
export const dayOf = (iso: string): string => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** The ISO time a day means: its start, in the owner's own zone ("archived that day"). */
export const expiryOf = (day: string): string => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, date ?? 1).toISOString();
};

const dayIsReal = (day: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match === null) {
    return false;
  }
  const [year = 0, month = 1, date = 1] = match.slice(1).map(Number);
  const parsed = new Date(year, month - 1, date);
  return (
    parsed.getFullYear() === year &&
    parsed.getMonth() === month - 1 &&
    parsed.getDate() === date &&
    year >= 1
  );
};

export const draftFromNote = (note: Note): NoteDraft => ({
  agentId: note.agentId,
  title: note.title,
  readWhenText: readWhenTextOf(note.readWhen),
  body: note.body,
  share: note.share,
  roleIds: note.roleIds,
  projectIds: note.projectIds,
  expiresOn: note.expiresAt === null ? '' : dayOf(note.expiresAt),
  trigger: note.trigger,
});

const byNumber = (a: number, b: number): number => a - b;

/** Whether two drafts hold the same text and choices; role order does not matter. */
export const sameDraft = (a: NoteDraft, b: NoteDraft): boolean =>
  a.agentId === b.agentId &&
  a.title === b.title &&
  a.readWhenText === b.readWhenText &&
  a.body === b.body &&
  a.share === b.share &&
  [...a.roleIds].sort(byNumber).join() === [...b.roleIds].sort(byNumber).join() &&
  [...a.projectIds].sort(byNumber).join() === [...b.projectIds].sort(byNumber).join() &&
  a.expiresOn === b.expiresOn &&
  a.trigger === b.trigger;

/**
 * Every refusal the form can know before asking the hub, by field, worded to be shown. A bare "Read
 * when" (the prefix and nothing after it) is refused here, as the hub refuses it. `mode` 'edit'
 * does not ask for an agent: the owner of a note never changes.
 */
export const validateDraft = (draft: NoteDraft, mode: 'create' | 'edit'): DraftErrors => {
  const errors: DraftErrors = {};
  if (mode === 'create' && draft.agentId === null) {
    errors.agentId = 'Pick the agent this note belongs to.';
  }
  const titleLength = draft.title.trim().length;
  if (titleLength === 0) {
    errors.title = 'Write a title: what to know, in one line.';
  } else if (titleLength > NOTE_TITLE_MAX) {
    errors.title = `Shorten it by ${titleLength - NOTE_TITLE_MAX} characters. Put the detail in the body.`;
  }
  const lineLength = readWhenLine(draft).length;
  if (draft.readWhenText.trim().length === 0) {
    errors.readWhen = `Finish the line after “${NOTE_READ_WHEN_PREFIX}” with the situation in which to read the note, for example “a test fails with connection refused”.`;
  } else if (lineLength > NOTE_READ_WHEN_MAX) {
    errors.readWhen = `Shorten it by ${lineLength - NOTE_READ_WHEN_MAX} characters: the line, “${NOTE_READ_WHEN_PREFIX}” included, holds ${NOTE_READ_WHEN_MAX}.`;
  }
  if (draft.body.trim().length === 0) {
    errors.body = 'Write the note: what happened, what to do, and how to tell it still holds.';
  } else if (draft.body.length > NOTE_BODY_MAX) {
    errors.body = `Shorten it by ${draft.body.length - NOTE_BODY_MAX} characters, or split it into two notes.`;
  }
  if (draft.share === 'role' && draft.roleIds.length === 0) {
    errors.roleIds = 'Pick at least one role, or share the note another way.';
  }
  if (draft.expiresOn !== '' && !dayIsReal(draft.expiresOn)) {
    errors.expiresAt = 'Pick a real date, or leave it empty.';
  }
  return errors;
};

/** The hub's refusals (a 400's `issues`) as errors by field, so each shows under the field it names. */
export const issuesToErrors = (
  issues: ReadonlyArray<{ readonly path: string; readonly message: string }>,
): DraftErrors => {
  const fieldOfPath: Record<string, DraftField> = {
    agentId: 'agentId',
    title: 'title',
    readWhen: 'readWhen',
    body: 'body',
    roleIds: 'roleIds',
    share: 'roleIds',
    projectIds: 'projectIds',
    expiresAt: 'expiresAt',
  };
  const errors: DraftErrors = {};
  for (const issue of issues) {
    const field = fieldOfPath[issue.path.split('.')[0] ?? ''];
    if (field !== undefined && errors[field] === undefined) {
      errors[field] = issue.message;
    }
  }
  return errors;
};

export type Prepared<Body> =
  { readonly ok: true; readonly body: Body } | { readonly ok: false; readonly errors: DraftErrors };

const sharing = (draft: NoteDraft): { share: NoteShare; roleIds: Array<number> } => ({
  share: draft.share,
  // a role list on a note not shared by role would be refused, so it is never sent
  roleIds: draft.share === 'role' ? [...draft.roleIds] : [],
});

/** The create request for a draft, or the errors that stop it. */
export const prepareCreate = (draft: NoteDraft): Prepared<NoteCreateBody> => {
  const errors = validateDraft(draft, 'create');
  if (Object.keys(errors).length > 0 || draft.agentId === null) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    body: {
      agentId: draft.agentId,
      title: draft.title.trim(),
      readWhen: readWhenLine(draft),
      body: draft.body,
      trigger: draft.trigger,
      projectIds: [...draft.projectIds],
      expiresAt: draft.expiresOn === '' ? null : expiryOf(draft.expiresOn),
      ...sharing(draft),
    },
  };
};

/**
 * The save request for a draft, made from `version` (the note as the owner opened it, or the
 * current one after a conflict). An expiry left as it was is not sent, so saving never moves it
 * to another time of the same day.
 */
export const prepareUpdate = (
  draft: NoteDraft,
  base: Note,
  version: number,
): Prepared<NoteUpdateBody> => {
  const errors = validateDraft(draft, 'edit');
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const expiryUnchanged = draft.expiresOn === draftFromNote(base).expiresOn;
  return {
    ok: true,
    body: {
      version,
      title: draft.title.trim(),
      readWhen: readWhenLine(draft),
      body: draft.body,
      trigger: draft.trigger,
      projectIds: [...draft.projectIds],
      ...(expiryUnchanged
        ? {}
        : { expiresAt: draft.expiresOn === '' ? null : expiryOf(draft.expiresOn) }),
      ...sharing(draft),
    },
  };
};
