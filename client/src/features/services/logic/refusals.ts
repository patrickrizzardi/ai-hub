import * as v from 'valibot';

import { describeFailure } from '@/lib/failure';
import { ErrorResponseSchema } from '@shared/validation/ErrorResponse';
import type { ServicesErrorCode } from '@shared/validation/ServiceAttachment';

/*
 * A refusal of the attach and edit dialogs, read off the hub's answer: its message (written to be
 * shown, with the names in it), the fields it names (`databases.1`, `env.password`,
 * `removeDatabases.0`), and, by its stable code (ServiceAttachment.ts servicesErrorCodes), what the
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
  databaseNameLeftover: {
    next: 'Pick another name; the leftover database stays until its owner drops it.',
    link: null,
  },
  envNameInvalid: none,
  envNameReserved: none,
  envNameSecret: none,
  envNameAttachment: none,
  attachmentInUse: none,
  serviceInUse: none,
  versionInUse: none,
  provisionFailed: { next: 'The instance and its last log lines are in', link: settings },
  editFailed: { next: 'The instance and its last log lines are in', link: settings },
  detachFailed: { next: 'The instance and its last log lines are in', link: settings },
  sessionCopyFailed: { next: 'The instance and its last log lines are in', link: settings },
  attachmentBroken: none,
  sessionScopeNeedsSession: none,
  databaseNamesOverlap: none,
  startFailed: { next: 'The instance and its last log lines are in', link: settings },
  entryFixed: none,
  databaseFixed: none,
  databaseCarried: none,
  versionNotFound: none,
};

export interface ServicesRefusal {
  /** The hub's code; null for a failure that carries none (the network, an older or newer hub). */
  readonly code: ServicesErrorCode | null;
  readonly message: string;
  /** Each refused field's message, by its path in the request. */
  readonly fields: ReadonlyMap<string, string>;
  readonly next: string | null;
  readonly link: RefusalLink | null;
}

/** The refusal a failed attach, preview or edit answered, or null when nothing failed. */
export const readRefusal = (error: unknown): ServicesRefusal | null => {
  if (error === null || error === undefined) {
    return null;
  }
  const body: unknown = typeof error === 'object' && 'body' in error ? error.body : undefined;
  const parsed = v.safeParse(ErrorResponseSchema, body);
  const code = parsed.success ? (parsed.output.code ?? null) : null;
  const step = code === null ? none : nextSteps[code];
  return {
    code,
    message: parsed.success ? parsed.output.error : describeFailure(error).message,
    fields: new Map(
      (parsed.success ? (parsed.output.issues ?? []) : []).map((issue) => [
        issue.path,
        issue.message,
      ]),
    ),
    next: step.next,
    link: step.link,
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
});

/**
 * Whether the refusal belongs in the dialog's foot: it names no field the dialog shows (`shown`, the
 * paths its fields render), so nothing else would show it.
 */
export const isWholeRefusal = (
  refusal: ServicesRefusal,
  shown: (path: string) => boolean,
): boolean => ![...refusal.fields.keys()].some(shown);
