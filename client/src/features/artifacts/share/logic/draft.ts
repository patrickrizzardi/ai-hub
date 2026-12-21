import type { ShareMarksSetting } from '@shared/validation/ArtifactShare';

import type { ArtifactShare } from '../api';
import type { ExpiryChoice } from './expiry';
import { expiresAtOf, relativeChoiceOf, toLocalInput } from './expiry';

type ShareAccess = ArtifactShare['access'];

export interface ShareDraft {
  readonly access: ShareAccess | null;
  readonly emails: ReadonlyArray<string>;
  readonly marks: ShareMarksSetting;
  readonly marksSteppedDown: boolean;
  readonly pinned: boolean;
  readonly pinnedVersion: number;
  readonly expiry: ExpiryChoice;
  readonly expiryDate: string;
}

export interface ShareIssue {
  readonly field: 'access' | 'emails' | 'expiry';
  readonly message: string;
}

export interface ShareCreateBody {
  readonly access: ShareAccess;
  readonly emails?: Array<string>;
  readonly marks?: ShareMarksSetting;
  readonly version?: number;
  readonly expiresAt: string | null;
}

export interface SharePatchBody {
  readonly emails?: Array<string>;
  readonly marks?: ShareMarksSetting;
  readonly version?: number | null;
  readonly expiresAt?: string | null;
}

const MAX_EMAILS = 50;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export const isEmail = (text: string): boolean => EMAIL_PATTERN.test(text);

const cleanEmails = (emails: ReadonlyArray<string>): Array<string> => [
  ...new Set(emails.map((email) => email.trim().toLowerCase())),
];

const startOf = (share: ArtifactShare | null): Pick<ShareDraft, 'expiry' | 'expiryDate'> => {
  if (share === null) return { expiry: '7d', expiryDate: '' };
  if (share.expiresAt === null) return { expiry: 'never', expiryDate: '' };
  const relative = relativeChoiceOf(share.createdAt, share.expiresAt);
  return { expiry: relative ?? 'date', expiryDate: toLocalInput(share.expiresAt) };
};

export const startDraft = (share: ArtifactShare | null, latestVersion: number): ShareDraft => ({
  access: share?.access ?? null,
  emails: share?.emails ?? [],
  marks: share?.marks ?? 'hidden',
  marksSteppedDown: false,
  pinned: share !== null && share.pinnedVersion !== null,
  pinnedVersion: share?.pinnedVersion ?? latestVersion,
  ...startOf(share),
});

export const accessChoice = (draft: ShareDraft, access: ShareAccess): Partial<ShareDraft> => {
  if (access === 'public' && draft.marks === 'write') {
    return { access, marks: 'read', marksSteppedDown: true };
  }
  return { access, marksSteppedDown: access === 'public' && draft.marksSteppedDown };
};

export const marksChoice = (marks: ShareMarksSetting): Partial<ShareDraft> => ({
  marks,
  marksSteppedDown: false,
});

export const draftIssues = (draft: ShareDraft, now: number): Array<ShareIssue> => {
  const issues: Array<ShareIssue> = [];
  if (draft.access === null) {
    issues.push({ field: 'access', message: 'Choose who can open it.' });
  }
  if (draft.access === 'email') {
    const emails = cleanEmails(draft.emails);
    const bad = emails.find((email) => !isEmail(email));
    if (bad !== undefined) {
      issues.push({
        field: 'emails',
        message: `“${bad}” isn’t a full email address. Add the ending, such as pat@vpm.solutions, or remove it.`,
      });
    } else if (emails.length === 0) {
      issues.push({ field: 'emails', message: 'Add at least one email address.' });
    } else if (emails.length > MAX_EMAILS) {
      issues.push({ field: 'emails', message: `At most ${MAX_EMAILS} emails.` });
    }
  }
  const expiresAt = expiresAtOf(draft.expiry, draft.expiryDate, now);
  if (expiresAt === undefined) {
    issues.push({ field: 'expiry', message: 'Pick a date and time.' });
  } else if (expiresAt !== null && Date.parse(expiresAt) <= now) {
    issues.push({ field: 'expiry', message: 'Pick a date and time in the future.' });
  }
  return issues;
};

export const createBodyOf = (draft: ShareDraft, now: number): ShareCreateBody => ({
  access: draft.access ?? 'public',
  ...(draft.access === 'email' ? { emails: cleanEmails(draft.emails) } : {}),
  ...(draft.marks === 'hidden' ? {} : { marks: draft.marks }),
  ...(draft.pinned ? { version: draft.pinnedVersion } : {}),
  expiresAt: expiresAtOf(draft.expiry, draft.expiryDate, now) ?? null,
});

const sameList = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length && left.every((item, position) => item === right[position]);

export const patchBodyOf = (
  draft: ShareDraft,
  share: ArtifactShare,
  now: number,
): SharePatchBody | null => {
  const emails = cleanEmails(draft.emails);
  const start = startOf(share);
  const keptExpiry =
    draft.expiry === start.expiry &&
    (draft.expiry !== 'date' || draft.expiryDate === start.expiryDate);
  const version = draft.pinned ? draft.pinnedVersion : null;
  const body: SharePatchBody = {
    ...(share.access === 'email' && !sameList(emails, cleanEmails(share.emails)) ? { emails } : {}),
    ...(draft.marks === share.marks ? {} : { marks: draft.marks }),
    ...(version === share.pinnedVersion ? {} : { version }),
    ...(keptExpiry ? {} : { expiresAt: expiresAtOf(draft.expiry, draft.expiryDate, now) ?? null }),
  };
  return Object.keys(body).length === 0 ? null : body;
};
