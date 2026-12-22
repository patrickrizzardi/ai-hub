import * as v from 'valibot';

const shareAccesses = ['public', 'email'] as const;
export type ShareAccessKind = (typeof shareAccesses)[number];

const shareMarksSettings = ['hidden', 'read', 'write'] as const;
export type ShareMarksSetting = (typeof shareMarksSettings)[number];

const SHARE_EMAILS_MAX = 50;

const ShareEmailSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.maxLength(254),
  v.email('Must be an email address'),
);

const ShareEmailsSchema = v.pipe(
  v.array(ShareEmailSchema),
  v.maxLength(SHARE_EMAILS_MAX, `At most ${SHARE_EMAILS_MAX} emails`),
  v.transform((emails) => [...new Set(emails)]),
);

const VersionSchema = v.pipe(v.number(), v.integer(), v.minValue(1));

const ExpiresAtSchema = v.pipe(v.string(), v.isoTimestamp('Must be an ISO 8601 timestamp'));

export const ArtifactShareCreateSchema = v.pipe(
  v.strictObject({
    access: v.picklist(shareAccesses),
    emails: v.optional(ShareEmailsSchema),
    marks: v.optional(v.picklist(shareMarksSettings)),
    version: v.optional(VersionSchema),
    expiresAt: v.optional(v.nullable(ExpiresAtSchema)),
  }),
  v.check(
    (input) => (input.access === 'email') === (input.emails ?? []).length > 0,
    'An email share needs at least one email, and a public share takes none',
  ),
  v.check(
    (input) => input.marks !== 'write' || input.access === 'email',
    'Only an email share can take marks and comments from viewers',
  ),
);

export const ArtifactSharePatchSchema = v.pipe(
  v.strictObject({
    emails: v.optional(ShareEmailsSchema),
    marks: v.optional(v.picklist(shareMarksSettings)),
    version: v.optional(v.nullable(VersionSchema)),
    expiresAt: v.optional(v.nullable(ExpiresAtSchema)),
  }),
  v.check(
    (input) =>
      input.emails !== undefined ||
      input.marks !== undefined ||
      input.version !== undefined ||
      input.expiresAt !== undefined,
    'Give at least one of emails, marks, version, expiresAt',
  ),
);

export type ArtifactSharePatch = v.InferOutput<typeof ArtifactSharePatchSchema>;

export interface ShareLinkState {
  predatesMarks: boolean;
  missingMarks: Array<number>;
  changedMarks: Array<number>;
  marksUpTo: Date | null;
  publishedAt: Date | null;
}

export interface ArtifactShareView {
  id: string;
  artifactId: string;
  linkId: string;
  url: string;
  access: ShareAccessKind;
  emails: Array<string>;
  marks: ShareMarksSetting;
  pinnedVersion: number | null;
  publishedVersion: number | null;
  lastPublishError: string | null;
  lastIntakeError: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  status: 'active' | 'expired' | 'revoked';
  link: ShareLinkState | null;
  createdAt: Date;
  updatedAt: Date;
}
