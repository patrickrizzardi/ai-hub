import * as v from 'valibot';

import { describeFailure } from '@/lib/failure';
import { ErrorResponseSchema } from '@shared/validation/ErrorResponse';
import { servicesErrorCodes } from '@shared/validation/ServiceAttachment';
import type { ServicesErrorCode } from '@shared/validation/ServiceAttachment';

/*
 * A refusal of the attach and edit dialogs, read off the hub's answer: its message (written to be
 * shown, with the names in it), the fields it names (`databases.1`, `env.password`,
 * `removeDatabases.0`), the database server's own line (`detail`) and a failed start's last log
 * lines (`reasons`), and, by its stable code (ServiceAttachment.ts servicesErrorCodes), what the
 * owner can do next and where. A refusal about one field shows at that field; the rest show in the
 * dialog's foot with the next step.
 */

export interface RefusalLink {
  readonly to: string;
  readonly label: string;
}

interface NextStep {
  /** The sentence after the hub's message, or null when the message already says what to do. */
  readonly next: string | null;
  readonly link: RefusalLink | null;
}

const settings: RefusalLink = { to: '/settings/services', label: 'Settings › Services' };

const none: NextStep = { next: null, link: null };

/** What each code adds to the hub's message. */
export const nextSteps: Record<ServicesErrorCode, NextStep> = {
  serviceDisabled: { next: 'Switch it on, then attach.', link: settings },
  versionNotAllowed: { next: 'Pick an allowed version, or allow this one.', link: settings },
  alreadyAttached: {
    next: 'Edit the attachment it has, or pick another version.',
    link: null,
  },
  databaseNameInvalid: none,
  databaseNameCollides: none,
  // the hub's message says to pick another name and how the leftover can go
  databaseNameLeftover: none,
  envNameInvalid: none,
  envNameReserved: none,
  envNameSecret: none,
  envNameAttachment: none,
  attachmentInUse: none,
  serviceInUse: none,
  versionInUse: none,
  // these four happen on a running instance: the server's own line is the refusal's detail, and
  // Settings has nothing more to show
  provisionFailed: none,
  editFailed: none,
  detachFailed: none,
  sessionCopyFailed: none,
  attachmentBroken: none,
  sessionScopeNeedsSession: none,
  databaseNamesOverlap: none,
  startFailed: { next: 'The instance and its last log lines are in', link: settings },
  entryFixed: none,
  databaseFixed: none,
  databaseCarried: none,
  versionNotFound: none,
  // a wipe of an instance another account attaches: the message says what to do instead
  instanceShared: none,
};

/** The text as a sentence: a message the hub ends with no full stop gets one before the next step. */
export const sentence = (text: string): string =>
  /[.!?…:]$/.test(text.trim()) ? text : `${text}.`;

/**
 * A refusal's words where a field shows it: the message, then the next step when it has one with
 * no link (a link belongs in the foot), so a refusal raised at a field never loses what to do.
 */
export const atField = (code: ServicesErrorCode | null, message: string): string => {
  const step = code === null ? none : nextSteps[code];
  return step.next === null || step.link !== null ? message : `${sentence(message)} ${step.next}`;
};

export interface ServicesRefusal {
  /** The hub's code; null for a failure that carries none (the network, an older or newer hub). */
  readonly code: ServicesErrorCode | null;
  readonly message: string;
  /** Each refused field's message, by its path in the request. */
  readonly fields: ReadonlyMap<string, string>;
  readonly next: string | null;
  readonly link: RefusalLink | null;
  /** What the database server said, scrubbed, shown under the message; null when it said nothing. */
  readonly detail: string | null;
  /**
   * A failed start's last lines from the container, shown in the foot. A first attach's instance
   * is removed when it fails to start, so these lines are the only place the owner sees why.
   */
  readonly reasons: ReadonlyArray<string>;
}

// The error body's code when it is a Services one; the body also carries the toolchains routes'
// codes, which no Services dialog is answered with.
const isServicesCode = (code: string | undefined): code is ServicesErrorCode =>
  (servicesErrorCodes as ReadonlyArray<string | undefined>).includes(code);

/** The refusal a failed attach, preview or edit answered, or null when nothing failed. */
export const readRefusal = (error: unknown): ServicesRefusal | null => {
  if (error === null || error === undefined) {
    return null;
  }
  const body: unknown = typeof error === 'object' && 'body' in error ? error.body : undefined;
  const parsed = v.safeParse(ErrorResponseSchema, body);
  const code = parsed.success && isServicesCode(parsed.output.code) ? parsed.output.code : null;
  const reasons = parsed.success ? (parsed.output.reasons ?? []) : [];
  // the lines are shown here, so the pointer to where Settings shows them goes; a first attach
  // that removed its instance has no row there to point at (the message says nothing was attached)
  const gone = parsed.success && parsed.output.instanceKept === false;
  const step = code === null || reasons.length > 0 || gone ? none : nextSteps[code];
  return {
    code,
    message: parsed.success ? parsed.output.error : describeFailure(error).message,
    fields: new Map(
      (parsed.success ? (parsed.output.issues ?? []) : []).map((issue) => [
        issue.path,
        atField(code, issue.message),
      ]),
    ),
    next: step.next,
    link: step.link,
    detail: parsed.success ? (parsed.output.detail ?? null) : null,
    reasons,
  };
};

/** A refusal the preview answered (the whole attach, or one name), with its next step. */
export const previewRefusal = (refusal: {
  readonly code: ServicesErrorCode;
  readonly message: string;
}): ServicesRefusal => ({
  code: refusal.code,
  message: refusal.message,
  fields: new Map(),
  ...nextSteps[refusal.code],
  detail: null,
  reasons: [],
});

/**
 * Whether the refusal belongs in the dialog's foot: it names no field the dialog shows (`shown`, the
 * paths its fields render), so nothing else would show it.
 */
export const isWholeRefusal = (
  refusal: ServicesRefusal,
  shown: (path: string) => boolean,
): boolean => ![...refusal.fields.keys()].some(shown);
