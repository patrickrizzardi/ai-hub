import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';
import Artifact from '../../../database/models/Artifact';
import ArtifactShare from '../../../database/models/ArtifactShare';
import {
  ArtifactShareCreateSchema,
  ArtifactSharePatchSchema,
} from '../../../../shared/validation/ArtifactShare';
import type {
  ArtifactSharePatch,
  ArtifactShareView,
  ShareMarksSetting,
} from '../../../../shared/validation/ArtifactShare';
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
import { freezeFrames, freezeMarks } from './freeze';
import { takeInOutsideMarks } from './intake';
import { linkStateOf } from './linkState';
import {
  newLinkId,
  readSnapshot,
  removeSnapshot,
  ShareWriteError,
  writeSnapshot,
} from './snapshotFiles';

const PATH_BY_ACCESS = { public: 's', email: 'e' } as const;

const SHARE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const noSuchShare = (): ArtifactError => new ArtifactError('No such share', 'notFound');

const shareOrigin = (): string => {
  const origin = Bun.env['SHARE_PUBLIC_ORIGIN'] ?? '';
  if (origin === '') {
    throw invalidField('', 'Sharing is not set up on this hub: SHARE_PUBLIC_ORIGIN is empty');
  }
  return origin.replace(/\/+$/u, '');
};

const shareUrl = (share: Pick<ArtifactShare, 'access' | 'linkId'>): string =>
  `${shareOrigin()}/${PATH_BY_ACCESS[share.access]}/${share.linkId}`;

const statusOf = (share: ArtifactShare, now: Date): ArtifactShareView['status'] => {
  if (share.revokedAt !== null) return 'revoked';
  if (share.expiresAt !== null && share.expiresAt <= now) return 'expired';
  return 'active';
};

const viewOfShare = async (share: ArtifactShare): Promise<ArtifactShareView> => {
  const status = statusOf(share, new Date());
  return {
    ...plainViewOf(share, status),
    link: await linkStateOf({
      id: share.id,
      linkId: share.linkId,
      artifactId: share.artifactId,
      marks: share.marks,
      status,
    }),
  };
};

const plainViewOf = (
  share: ArtifactShare,
  status: ArtifactShareView['status'],
): Omit<ArtifactShareView, 'link'> => ({
  id: share.id,
  artifactId: share.artifactId,
  linkId: share.linkId,
  url: shareUrl(share),
  access: share.access,
  emails: share.emails,
  marks: share.marks,
  pinnedVersion: share.pinnedVersion,
  publishedVersion: share.publishedVersion,
  lastPublishError: share.lastPublishError,
  lastIntakeError: share.lastIntakeError,
  expiresAt: share.expiresAt,
  revokedAt: share.revokedAt,
  status,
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

const pinnedVersionAfter = (
  artifact: Artifact,
  current: number | null,
  requested: number | null | undefined,
): number | null => {
  if (requested === undefined) return current;
  return requested === null ? null : checkedVersion(artifact, requested);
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
  marks: ShareMarksSetting;
  expiresAt: Date | null;
  pinned: boolean;
}

const publish = async (input: PublishInput, transaction: Transaction): Promise<void> => {
  const { artifact, linkId, version, access, emails, marks, expiresAt, pinned } = input;
  const stored = await framesAt(artifact.id, version, transaction);
  const frames = await freezeFrames(artifact.userId, stored);
  const snapshot: ShareSnapshot = {
    format: 1,
    linkId,
    access,
    emails,
    expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
    title: artifact.title,
    artifactVersion: version,
    versionMode: pinned ? 'pinned' : 'latest',
    frames,
    marks: await freezeMarks({
      artifactId: artifact.id,
      version,
      setting: marks,
      frames,
      linkId,
    }),
    publishedAt: new Date().toISOString(),
  };
  await writeSnapshot(snapshot);
};

export const createShare = async (
  userId: number,
  artifactId: string,
  input: unknown,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const parsed = parseInput(ArtifactShareCreateSchema, input);
  if (!parsed.ok) return parsed;
  const { access, emails = [], marks = 'hidden', version: pinned } = parsed.value;
  const linkId = newLinkId();
  const result = await attempt(async () => {
    shareOrigin();
    const expiresAt = checkedExpiry(parsed.value.expiresAt) ?? null;
    return sequelize.transaction(async (transaction) => {
      const artifact = await lockedArtifact(userId, artifactId, transaction);
      const version = checkedVersion(artifact, pinned ?? artifact.latestVersion);
      await publish(
        {
          artifact,
          linkId,
          version,
          access,
          emails,
          marks,
          expiresAt,
          pinned: pinned !== undefined,
        },
        transaction,
      );
      return ArtifactShare.create(
        {
          linkId,
          artifactId: artifact.id,
          userId,
          access,
          emails,
          marks,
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
  return { ok: true, value: await viewOfShare(result.value) };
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
    return Promise.all(rows.map(viewOfShare));
  });

type SharePatch = ArtifactSharePatch;

const checkPatchFits = (share: ArtifactShare, patch: SharePatch): void => {
  if (share.revokedAt !== null) {
    throw new ArtifactError('This share was revoked; make a new one', 'conflict');
  }
  if (patch.emails !== undefined && share.access === 'public') {
    throw invalidField('emails', 'A public share has no emails');
  }
  if (patch.emails?.length === 0) {
    throw invalidField('emails', 'An email share needs at least one email');
  }
  if (patch.marks === 'write' && share.access === 'public') {
    throw invalidField('marks', 'Only an email share can take marks and comments from viewers');
  }
};

interface SettingsRewrite {
  share: ArtifactShare;
  artifact: Artifact;
  patch: SharePatch;
  next: { emails: Array<string>; marks: ShareMarksSetting; expiresAt: Date | null };
  publishNow: () => Promise<void>;
}

const rewriteSettings = async (rewrite: SettingsRewrite): Promise<boolean> => {
  const { share, artifact, patch, next, publishNow } = rewrite;
  const published = await readSnapshot(share.linkId);
  if (
    published === null ||
    (patch.marks !== undefined && published.frames.some((frame) => frame.frameId === null))
  ) {
    await publishNow();
    return true;
  }
  await writeSnapshot({
    ...published,
    emails: next.emails,
    expiresAt: next.expiresAt === null ? null : next.expiresAt.toISOString(),
    marks:
      patch.marks === undefined
        ? published.marks
        : await freezeMarks({
            artifactId: artifact.id,
            version: published.artifactVersion,
            setting: next.marks,
            frames: published.frames,
            linkId: share.linkId,
          }),
  });
  return false;
};

export const updateShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
  input: unknown,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const parsed = parseInput(ArtifactSharePatchSchema, input);
  if (!parsed.ok) return parsed;
  const patch = parsed.value;
  if (patch.emails !== undefined && SHARE_ID.test(shareId)) {
    await takeInOutsideMarks({ shareId, userId });
  }
  const result = await attempt(async () => {
    const expiresAt = checkedExpiry(patch.expiresAt);
    return sequelize.transaction(async (transaction) => {
      const artifact = await lockedArtifact(userId, artifactId, transaction);
      const share = await lockedShare(userId, artifactId, shareId, transaction);
      checkPatchFits(share, patch);
      const next = {
        emails: patch.emails ?? share.emails,
        marks: patch.marks ?? share.marks,
        expiresAt: expiresAt === undefined ? share.expiresAt : expiresAt,
        pinnedVersion: pinnedVersionAfter(artifact, share.pinnedVersion, patch.version),
      };
      const followsButBehind =
        next.pinnedVersion === null && share.publishedVersion !== artifact.latestVersion;
      const version = next.pinnedVersion ?? artifact.latestVersion;
      const publishNow = async (): Promise<void> =>
        publish(
          {
            artifact,
            linkId: share.linkId,
            version,
            access: share.access,
            ...next,
            pinned: next.pinnedVersion !== null,
          },
          transaction,
        );
      let republished = false;
      let catchUpFailure: string | null = null;
      if (patch.version !== undefined) {
        await publishNow();
        republished = true;
      } else if (followsButBehind) {
        catchUpFailure = await publishNow().then(
          () => null,
          (error: unknown) => {
            console.error(`Catching share ${share.id} up to the artifact failed`, error);
            return failureText(error);
          },
        );
        republished = catchUpFailure === null;
      }
      if (!republished) {
        republished = await rewriteSettings({ share, artifact, patch, next, publishNow });
      }
      return share.update(
        {
          ...next,
          publishedVersion: republished ? version : share.publishedVersion,
          lastPublishError: republished ? null : (catchUpFailure ?? share.lastPublishError),
        },
        { transaction },
      );
    });
  });
  return result.ok ? { ok: true, value: await viewOfShare(result.value) } : result;
};

export const revokeShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
): Promise<ArtifactResult<ArtifactShareView>> => {
  if (SHARE_ID.test(shareId)) await takeInOutsideMarks({ shareId, userId });
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      await lockedArtifact(userId, artifactId, transaction);
      const share = await lockedShare(userId, artifactId, shareId, transaction);
      if (share.revokedAt !== null) return share;
      await removeSnapshot(share.linkId);
      return share.update({ revokedAt: new Date() }, { transaction });
    }),
  );
  return result.ok ? { ok: true, value: await viewOfShare(result.value) } : result;
};

const refreezeMarksOfPinned = async (
  artifact: Artifact,
  share: ArtifactShare,
  transaction: Transaction,
): Promise<void> => {
  const published = await readSnapshot(share.linkId);
  if (published === null || published.frames.some((frame) => frame.frameId === null)) {
    await publish(
      {
        artifact,
        linkId: share.linkId,
        version: share.pinnedVersion ?? artifact.latestVersion,
        access: share.access,
        emails: share.emails,
        marks: share.marks,
        expiresAt: share.expiresAt,
        pinned: true,
      },
      transaction,
    );
    return;
  }
  await writeSnapshot({
    ...published,
    marks: await freezeMarks({
      artifactId: artifact.id,
      version: published.artifactVersion,
      setting: share.marks,
      frames: published.frames,
      linkId: share.linkId,
    }),
    publishedAt: new Date().toISOString(),
  });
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
      await refreezeMarksOfPinned(artifact, share, transaction);
      return share.update({ lastPublishError: null }, { transaction });
    }
    await publish(
      {
        artifact,
        linkId: share.linkId,
        version: artifact.latestVersion,
        access: share.access,
        emails: share.emails,
        marks: share.marks,
        expiresAt: share.expiresAt,
        pinned: false,
      },
      transaction,
    );
    return share.update(
      { publishedVersion: artifact.latestVersion, lastPublishError: null },
      { transaction },
    );
  });

const failureText = (error: unknown): string =>
  error instanceof ArtifactError
    ? error.message
    : 'The hub could not publish this version: an unexpected error; see the hub log';

const recordFailure = async (shareId: string, error: unknown): Promise<void> => {
  console.error(`Republishing share ${shareId} failed`, error);
  await ArtifactShare.update({ lastPublishError: failureText(error) }, { where: { id: shareId } });
};

export const republishShare = async (
  userId: number,
  artifactId: string,
  shareId: string,
): Promise<ArtifactResult<ArtifactShareView>> => {
  const result = await attempt(async () => republishOne(userId, artifactId, shareId));
  if (!result.ok) {
    if (result.error.kind === 'invalid' || result.error instanceof ShareWriteError) {
      await recordFailure(shareId, result.error);
    }
    return result;
  }
  return { ok: true, value: await viewOfShare(result.value) };
};

export interface ShareNote {
  access: ArtifactShare['access'];
  url: string;
  pinnedVersion: number | null;
  publishError: string | null;
}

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
