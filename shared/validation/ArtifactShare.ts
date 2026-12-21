import * as v from 'valibot';

/*
 * Sharing an artifact outside the hub (migration 175; server/modules/artifacts/share/, hub-share/).
 * A share publishes one frozen copy of the artifact's pages to hub-share, which serves them on its own
 * host, never the hub's. All routes are under /api/v1 and for the owner only; an artifact (or share) of
 * another user answers 404, as a missing one does:
 *   POST   /artifacts/:id/shares                   201 ArtifactShareView; ArtifactShareCreateSchema
 *   GET    /artifacts/:id/shares                   ArtifactShareView[], newest first, revoked included
 *   PATCH  /artifacts/:id/shares/:shareId          200 ArtifactShareView; ArtifactSharePatchSchema
 *   DELETE /artifacts/:id/shares/:shareId          200 ArtifactShareView, revoked (idempotent)
 *   POST   /artifacts/:id/shares/:shareId/republish  200 ArtifactShareView; retries a failed republish
 * Access: `public` is served at `<origin>/s/<linkId>`, anyone with the link; `email` at
 * `<origin>/e/<linkId>`, behind Cloudflare Access, and only to a signed-in email on `emails`. A share
 * is served under the path of its own access mode only. `linkId` is 128 random bits (base64url), made
 * by the hub and kept across republishes. The access mode never changes: revoke and make another.
 * A share with `pinnedVersion` null follows the artifact: each save republishes it. One with a
 * `pinnedVersion` stays frozen at that version. After `expiresAt`, or once revoked, it is not served.
 * A save never fails because a republish failed: the share's `lastPublishError` says why and
 * `publishedVersion` lags `latestVersion` until POST .../republish (or the next save) succeeds.
 * Errors: 400 invalid input or nothing shareable (a repo frame that cannot be read, a version with
 * only recordings), 404, 409 a revoked or expired share changed, or a pinned share republished.
 * Frames that are recordings (video, screenshot, api-exchanges) are left out of a share.
 */

export const shareAccesses = ['public', 'email'] as const;
export type ShareAccessKind = (typeof shareAccesses)[number];

export const SHARE_EMAILS_MAX = 50;

export const ShareEmailSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.maxLength(254),
  v.email('Must be an email address'),
);

export const ShareEmailsSchema = v.pipe(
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
    version: v.optional(VersionSchema),
    expiresAt: v.optional(v.nullable(ExpiresAtSchema)),
  }),
  v.check(
    (input) => (input.access === 'email') === (input.emails ?? []).length > 0,
    'An email share needs at least one email, and a public share takes none',
  ),
);

export const ArtifactSharePatchSchema = v.pipe(
  v.strictObject({
    emails: v.optional(ShareEmailsSchema),
    version: v.optional(v.nullable(VersionSchema)),
    expiresAt: v.optional(v.nullable(ExpiresAtSchema)),
  }),
  v.check(
    (input) =>
      input.emails !== undefined || input.version !== undefined || input.expiresAt !== undefined,
    'Give at least one of emails, version, expiresAt',
  ),
);

export type ArtifactShareCreate = v.InferOutput<typeof ArtifactShareCreateSchema>;
export type ArtifactSharePatch = v.InferOutput<typeof ArtifactSharePatchSchema>;

export interface ArtifactShareView {
  id: string;
  artifactId: string;
  linkId: string;
  url: string;
  access: ShareAccessKind;
  emails: Array<string>;
  pinnedVersion: number | null;
  publishedVersion: number | null;
  lastPublishError: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  status: 'active' | 'expired' | 'revoked';
  createdAt: Date;
  updatedAt: Date;
}
