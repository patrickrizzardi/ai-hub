import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';
import Artifact from '../../../database/models/Artifact';
import ArtifactShare from '../../../database/models/ArtifactShare';
import {
  ArtifactShareCreateSchema,
  ArtifactSharePatchSchema,
} from '../../../../shared/validation/ArtifactShare';
import type { ArtifactShareView } from '../../../../shared/validation/ArtifactShare';
import type { ShareSnapshot } from '../../../../hub-share/snapshot';
import {
  ArtifactError,
  attempt,
  checkArtifactId,
  invalidField,
  noSuchArtifact,
  parseInput,
} from '../errors';
import type { ArtifactResult } from '../errors';
import { framesAt } from '../frames';
import { freezeFrames } from './freeze';
import { newLinkId, readSnapshot, removeSnapshot, writeSnapshot } from './snapshotFiles';

/*
 * An artifact's shares (shared/validation/ArtifactShare.ts says what they are and lists the routes).
 * A row holds the settings and the state of the last publish; the pages are the frozen file its
 * linkId names (snapshotFiles.ts), written by the hub and served by hub-share. Every function takes
 * the user and answers an ArtifactResult, like artifacts.ts.
 *
 * Every write locks the artifact's row and then the share's, in that order, so it queues behind a
 * save (artifacts.ts locks the same row) and two writes to one share queue: the later one reads
 * the artifact's latest version after the earlier one wrote. The file is written inside the
 * transaction, so a created share exists only if its file was written.
 */

const PATH_BY_ACCESS = { public: 's', email: 'e' } as const;

const SHARE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const noSuchShare = (): ArtifactError => new ArtifactError('No such share', 'notFound');

export const shareOrigin = (): string => {
  const origin = Bun.env['SHARE_PUBLIC_ORIGIN'] ?? '';
  if (origin === '') {
    throw invalidField('', 'Sharing is not set up on this hub: SHARE_PUBLIC_ORIGIN is empty');
  }
  return origin.replace(/\/+$/u, '');
};

export const shareUrl = (share: Pick<ArtifactShare, 'access' | 'linkId'>): string =>
  `${shareOrigin()}/${PATH_BY_ACCESS[share.access]}/${share.linkId}`;

const statusOf = (share: ArtifactShare, now: Date): ArtifactShareView['status'] => {
  if (share.revokedAt !== null) return 'revoked';
  if (share.expiresAt !== null && share.expiresAt <= now) return 'expired';
  return 'active';
};

export const viewOfShare = (share: ArtifactShare): ArtifactShareView => ({
  id: share.id,
  artifactId: share.artifactId,
  linkId: share.linkId,
  url: shareUrl(share),
  access: share.access,
  emails: share.emails,
  pinnedVersion: share.pinnedVersion,
  publishedVersion: share.publishedVersion,
  lastPublishError: share.lastPublishError,
  expiresAt: share.expiresAt,
  revokedAt: share.revokedAt,
  status: statusOf(share, new Date()),
  createdAt: share.createdAt,
  updatedAt: share.updatedAt,
});

const lockedArtifact = async (
  userId: number,
  artifactId: string,
  transaction: Transaction,
): Promise<Artifact> => {
  checkArtifactId(artifactId);
  const artifact = await Artifact.findOne({
    where: { id: artifactId, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (artifact === null) throw noSuchArtifact();
  return artifact;
};

const lockedShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
  transaction: Transaction,
): Promise<ArtifactShare> => {
  if (!SHARE_ID.test(shareId)) throw noSuchShare();
  const share = await ArtifactShare.findOne({
    where: { id: shareId, artifactId, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (share === null) throw noSuchShare();
  return share;
};

const checkedVersion = (artifact: Artifact, version: number): number => {
  if (version > artifact.latestVersion) {
    throw invalidField('version', `This artifact has versions 1 to ${artifact.latestVersion}`);
  }
  return version;
};

const checkedExpiry = (expiresAt: string | null | undefined): Date | null | undefined => {
  if (expiresAt === undefined || expiresAt === null) return expiresAt;
  const at = new Date(expiresAt);
  if (at.getTime() <= Date.now()) throw invalidField('expiresAt', 'Must be in the future');
  return at;
};

interface PublishInput {
  artifact: Artifact;
  linkId: string;
  version: number;
  access: ArtifactShare['access'];
  emails: Array<string>;
  expiresAt: Date | null;
}

// Freezes the artifact at the version and writes it as the share's file.
const publish = async (input: PublishInput, transaction: Transaction): Promise<void> => {
  const { artifact, linkId, version, access, emails, expiresAt } = input;
  const stored = await framesAt(artifact.id, version, transaction);
  const snapshot: ShareSnapshot = {
    format: 1,
    linkId,
    access,
    emails,
    expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
    title: artifact.title,
    artifactVersion: version,
    frames: await freezeFrames(artifact.userId, stored),
  };
  await writeSnapshot(snapshot);
};

/*
 * Makes a share and publishes it: the pages of the artifact's latest version (or `version`, which
 * pins the share to it) are frozen and written before the row commits. A repo frame that cannot be
 * read, or a version with no page, refuses it.
 */
export const createShare = async (
  userId: number,
  artifactId: string,
  input: unknown,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const parsed = parseInput(ArtifactShareCreateSchema, input);
  if (!parsed.ok) return parsed;
  const { access, emails = [], version: pinned } = parsed.value;
  const linkId = newLinkId();
  const result = await attempt(async () => {
    shareOrigin();
    const expiresAt = checkedExpiry(parsed.value.expiresAt) ?? null;
    return sequelize.transaction(async (transaction) => {
      const artifact = await lockedArtifact(userId, artifactId, transaction);
      const version = checkedVersion(artifact, pinned ?? artifact.latestVersion);
      await publish({ artifact, linkId, version, access, emails, expiresAt }, transaction);
      return ArtifactShare.create(
        {
          linkId,
          artifactId: artifact.id,
          userId,
          access,
          emails,
          pinnedVersion: pinned ?? null,
          publishedVersion: version,
          expiresAt,
        },
        { transaction },
      );
    });
  });
  if (!result.ok) {
    await removeSnapshot(linkId).catch((error: unknown) => {
      console.error(`Removing the file of the share ${linkId} that was not made failed`, error);
    });
    return result;
  }
  return { ok: true, value: viewOfShare(result.value) };
};

export const listShares = async (
  userId: number,
  artifactId: string,
): Promise<ArtifactResult<Array<ArtifactShareView>>> =>
  attempt(async () => {
    checkArtifactId(artifactId);
    if ((await Artifact.count({ where: { id: artifactId, userId } })) === 0) {
      throw noSuchArtifact();
    }
    const rows = await ArtifactShare.findAll({
      where: { artifactId, userId },
      order: [
        ['createdAt', 'DESC'],
        ['id', 'ASC'],
      ],
    });
    return rows.map(viewOfShare);
  });

/*
 * Changes a share's emails, expiry or version. Emails and expiry rewrite those settings in the
 * file already published, so a pinned share's pages stay as they were frozen; a new `version`
 * (null: follow the latest again) freezes the pages again. A revoked share is a 409.
 */
export const updateShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
  input: unknown,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const parsed = parseInput(ArtifactSharePatchSchema, input);
  if (!parsed.ok) return parsed;
  const patch = parsed.value;
  const result = await attempt(async () => {
    const expiresAt = checkedExpiry(patch.expiresAt);
    return sequelize.transaction(async (transaction) => {
      const artifact = await lockedArtifact(userId, artifactId, transaction);
      const share = await lockedShare(userId, artifactId, shareId, transaction);
      if (share.revokedAt !== null) {
        throw new ArtifactError('This share was revoked; make a new one', 'conflict');
      }
      if (patch.emails !== undefined && share.access === 'public') {
        throw invalidField('emails', 'A public share has no emails');
      }
      if (patch.emails?.length === 0) {
        throw invalidField('emails', 'An email share needs at least one email');
      }
      const next = {
        emails: patch.emails ?? share.emails,
        expiresAt: expiresAt === undefined ? share.expiresAt : expiresAt,
        pinnedVersion:
          patch.version === undefined
            ? share.pinnedVersion
            : patch.version === null
              ? null
              : checkedVersion(artifact, patch.version),
      };
      const refreeze = patch.version !== undefined;
      const published = refreeze ? null : await readSnapshot(share.linkId);
      const version = next.pinnedVersion ?? artifact.latestVersion;
      if (published === null) {
        await publish(
          { artifact, linkId: share.linkId, version, access: share.access, ...next },
          transaction,
        );
      } else {
        await writeSnapshot({
          ...published,
          emails: next.emails,
          expiresAt: next.expiresAt === null ? null : next.expiresAt.toISOString(),
        });
      }
      return share.update(
        {
          ...next,
          publishedVersion: published === null ? version : share.publishedVersion,
          lastPublishError: published === null ? null : share.lastPublishError,
        },
        { transaction },
      );
    });
  });
  return result.ok ? { ok: true, value: viewOfShare(result.value) } : result;
};

/*
 * Stops serving the share and takes its file away; the row stays as a record. Asking again answers
 * the revoked share. The file goes first: a failure to remove it leaves the share active, never a
 * revoked share that is still served.
 */
export const revokeShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      await lockedArtifact(userId, artifactId, transaction);
      const share = await lockedShare(userId, artifactId, shareId, transaction);
      if (share.revokedAt !== null) return share;
      await removeSnapshot(share.linkId);
      return share.update({ revokedAt: new Date() }, { transaction });
    }),
  );
  return result.ok ? { ok: true, value: viewOfShare(result.value) } : result;
};

const republishOne = async (
  userId: number,
  artifactId: string,
  shareId: string,
): Promise<ArtifactShare> =>
  sequelize.transaction(async (transaction) => {
    const artifact = await lockedArtifact(userId, artifactId, transaction);
    const share = await lockedShare(userId, artifactId, shareId, transaction);
    if (share.revokedAt !== null) {
      throw new ArtifactError('This share was revoked; make a new one', 'conflict');
    }
    if (share.pinnedVersion !== null) {
      throw new ArtifactError(
        `This share is pinned to version ${share.pinnedVersion} and stays frozen; unpin it to follow the artifact`,
        'conflict',
      );
    }
    await publish(
      {
        artifact,
        linkId: share.linkId,
        version: artifact.latestVersion,
        access: share.access,
        emails: share.emails,
        expiresAt: share.expiresAt,
      },
      transaction,
    );
    return share.update(
      { publishedVersion: artifact.latestVersion, lastPublishError: null },
      { transaction },
    );
  });

const failureText = (error: unknown): string =>
  error instanceof ArtifactError ? error.message : 'The hub could not write the share file';

// Records why a republish failed on the share, where the owner sees it.
const recordFailure = async (shareId: string, error: unknown): Promise<void> => {
  console.error(`Republishing share ${shareId} failed`, error);
  await ArtifactShare.update({ lastPublishError: failureText(error) }, { where: { id: shareId } });
};

// Retries the republish of a share that follows its artifact; its failure is recorded and answered.
export const republishShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const result = await attempt(async () => republishOne(userId, artifactId, shareId));
  if (!result.ok) {
    if (result.error.kind === 'invalid') await recordFailure(shareId, result.error);
    return result;
  }
  return { ok: true, value: viewOfShare(result.value) };
};

// What an agent that saved an artifact is told about its shares.
export interface ShareNote {
  access: ArtifactShare['access'];
  url: string;
  pinnedVersion: number | null;
  publishError: string | null;
}

/*
 * After a save: republishes every share that follows the artifact and answers a note for each
 * active share. Never throws and never fails the save: a share that could not be republished keeps
 * its old pages and its `lastPublishError` says why.
 */
export const republishAfterSave = async (
  userId: number,
  artifactId: string,
): Promise<Array<ShareNote>> => {
  try {
    const now = new Date();
    const live = await ArtifactShare.findAll({
      where: {
        artifactId,
        userId,
        revokedAt: { [Op.is]: null },
        [Op.or]: [{ expiresAt: { [Op.is]: null } }, { expiresAt: { [Op.gt]: now } }],
      },
      order: [['createdAt', 'ASC']],
    });
    const notes: Array<ShareNote> = [];
    for (const share of live) {
      let publishError: string | null = null;
      if (share.pinnedVersion === null) {
        try {
          await republishOne(userId, artifactId, share.id);
        } catch (error) {
          publishError = failureText(error);
          await recordFailure(share.id, error);
        }
      }
      notes.push({
        access: share.access,
        url: shareUrl(share),
        pinnedVersion: share.pinnedVersion,
        publishError,
      });
    }
    return notes;
  } catch (error) {
    console.error(`Republishing the shares of artifact ${artifactId} failed`, error);
    return [];
  }
};
