import { createHash } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../../database/models';
import Session from '../../../database/models/Session';
import {
  ArtifactFrameLabelSchema,
  ArtifactTitleSchema,
  hubFrameKinds,
  PROOF_API_EXCHANGES_MAX_BYTES,
  PROOF_SCREENSHOT_MAX_BYTES,
  PROOF_VIDEO_MAX_BYTES,
} from '../../../../shared/validation/Artifact';
import type { HubFrameKind } from '../../../../shared/validation/Artifact';
import { insertArtifact, publishArtifact, checkProject } from '../artifacts';
import type { ArtifactWritten } from '../artifacts';
import { attempt, invalidField, parseInput } from '../errors';
import type { ArtifactResult } from '../errors';
import { promoteTempFile, removeMediaFiles, removeTempFiles, writeTempFile } from './files';

const MEDIA_RULES = {
  video: {
    capBytes: PROOF_VIDEO_MAX_BYTES,
    capText: '50 MB',
    mimes: ['video/mp4', 'video/webm'],
  },
  screenshot: {
    capBytes: PROOF_SCREENSHOT_MAX_BYTES,
    capText: '10 MB',
    mimes: ['image/png', 'image/jpeg', 'image/webp'],
  },
  'api-exchanges': {
    capBytes: PROOF_API_EXCHANGES_MAX_BYTES,
    capText: '4 MB',
    mimes: ['application/json'],
  },
} as const satisfies Record<
  HubFrameKind,
  { capBytes: number; capText: string; mimes: ReadonlyArray<string> }
>;

const ProofFrameSchema = v.pipe(
  v.object({
    label: ArtifactFrameLabelSchema,
    kind: v.picklist(hubFrameKinds),
    mime: v.string(),
    data: v.instance(Uint8Array),
  }),
  v.forward(
    v.check((frame) => frame.data.length > 0, 'A recording cannot be empty'),
    ['data'],
  ),
  v.forward(
    v.check(
      (frame) => frame.data.length <= MEDIA_RULES[frame.kind].capBytes,
      (issue) => {
        const { kind, data } = issue.input as { kind: HubFrameKind; data: Uint8Array };
        const rule = MEDIA_RULES[kind];
        return `A ${kind} is at most ${rule.capText} (${rule.capBytes} bytes); this one is ${data.length} bytes`;
      },
    ),
    ['data'],
  ),
  v.forward(
    v.check(
      (frame) => (MEDIA_RULES[frame.kind].mimes as ReadonlyArray<string>).includes(frame.mime),
      'The type does not match the kind',
    ),
    ['mime'],
  ),
);

const RecordProofSchema = v.object({
  userId: v.pipe(v.number(), v.integer()),
  sessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  projectId: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))),
  prNumber: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  prHeadSha: v.optional(
    v.pipe(v.string(), v.regex(/^[0-9a-f]{7,64}$/, 'Must be a lowercase hex SHA')),
  ),
  title: v.optional(ArtifactTitleSchema),
  frames: v.pipe(
    v.array(ProofFrameSchema),
    v.minLength(1, 'Give at least one frame'),
    v.maxLength(50),
  ),
});

export interface RecordProofInput {
  userId: number;
  sessionId: string | null;
  projectId: number | null;
  prNumber?: number | undefined;
  prHeadSha?: string | undefined;
  title?: string | undefined;
  frames: ReadonlyArray<{
    label: string;
    kind: HubFrameKind;
    mime: string;
    data: Uint8Array;
  }>;
}

export interface ProofRecorded extends ArtifactWritten {
  media: Array<{ id: string; frameId: string }>;
  replacedArtifactIds: Array<string>;
}

const lockPullRequest = async (
  transaction: Transaction,
  key: { userId: number; projectId: number; prNumber: number },
): Promise<void> => {
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, {
    bind: [`proof:${key.userId}:${key.projectId}:${key.prNumber}`],
    transaction,
  });
};

const replaceOlderProofs = async (
  transaction: Transaction,
  key: {
    userId: number;
    projectId: number | null;
    prNumber: number | undefined;
    prHeadSha: string | undefined;
  },
): Promise<{ artifactIds: Array<string>; mediaIds: Array<string> }> => {
  if (key.prNumber === undefined || key.projectId === null || key.prHeadSha === undefined) {
    return { artifactIds: [], mediaIds: [] };
  }
  const pullRequest = {
    userId: key.userId,
    projectId: key.projectId,
    prNumber: key.prNumber,
    prHeadSha: key.prHeadSha,
  };
  await lockPullRequest(transaction, pullRequest);
  return deleteArtifactsOfOtherHeads(transaction, pullRequest);
};

const deleteArtifactsOfOtherHeads = async (
  transaction: Transaction,
  key: { userId: number; projectId: number; prNumber: number; prHeadSha: string },
): Promise<{ artifactIds: Array<string>; mediaIds: Array<string> }> => {
  const old = await sequelize.query<{ artifactId: string }>(
    `SELECT p."artifactId" FROM "artifactProofs" p
       JOIN "artifacts" a ON a."id" = p."artifactId"
      WHERE a."userId" = $1 AND a."projectId" = $2 AND p."prNumber" = $3
        AND p."prHeadSha" IS DISTINCT FROM $4
      FOR UPDATE OF p`,
    {
      bind: [key.userId, key.projectId, key.prNumber, key.prHeadSha],
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const artifactIds = old.map((row) => row.artifactId);
  if (artifactIds.length === 0) return { artifactIds, mediaIds: [] };
  const media = await sequelize.query<{ id: string }>(
    `SELECT "id" FROM "artifactProofMedia" WHERE "artifactId" = ANY($1::uuid[])`,
    { bind: [artifactIds], type: QueryTypes.SELECT, transaction },
  );
  await sequelize.query(`DELETE FROM "artifacts" WHERE "id" = ANY($1::uuid[])`, {
    bind: [artifactIds],
    transaction,
  });
  return { artifactIds, mediaIds: media.map((row) => row.id) };
};

export const recordProof = async (
  input: RecordProofInput,
): Promise<ArtifactResult<ProofRecorded>> => {
  const parsed = parseInput(RecordProofSchema, input);
  if (!parsed.ok) return parsed;
  const { userId, sessionId, projectId, prNumber, prHeadSha, frames } = parsed.value;
  if (prNumber !== undefined && projectId === null) {
    return {
      ok: false,
      error: invalidField('projectId', 'A proof of a pull request needs its project'),
    };
  }
  const title = parsed.value.title ?? (prNumber === undefined ? 'Proof' : `Proof: PR #${prNumber}`);

  const tempPaths: Array<string> = [];
  const result = await attempt(async () => {
    await checkProject(userId, projectId);
    if (
      sessionId !== null &&
      (await Session.findOne({ attributes: ['id'], where: { id: sessionId, userId } })) === null
    ) {
      throw invalidField('sessionId', 'No such session');
    }
    const mediaIds = frames.map(() => crypto.randomUUID());
    for (const frame of frames) tempPaths.push(await writeTempFile(frame.data));

    const committed = await sequelize.transaction(async (transaction) => {
      const replaced = await replaceOlderProofs(transaction, {
        userId,
        projectId,
        prNumber,
        prHeadSha,
      });
      const written = await insertArtifact(
        { userId, sessionId, agentId: null },
        {
          title,
          projectId,
          frames: frames.map((frame, index) => ({
            label: frame.label,
            kind: frame.kind,
            content: mediaIds[index] ?? '',
          })),
        },
        transaction,
      );
      for (const [index, frame] of frames.entries()) {
        await sequelize.query(
          `INSERT INTO "artifactProofMedia" ("id", "artifactId", "userId", "kind", "mime", "bytes", "sha256")
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          {
            bind: [
              mediaIds[index],
              written.artifact.id,
              userId,
              frame.kind,
              frame.mime,
              frame.data.length,
              createHash('sha256').update(frame.data).digest('hex'),
            ],
            transaction,
          },
        );
      }
      await sequelize.query(
        `INSERT INTO "artifactProofs" ("artifactId", "userId", "sessionId", "prNumber", "prHeadSha")
         VALUES ($1, $2, $3, $4, $5)`,
        {
          bind: [written.artifact.id, userId, sessionId, prNumber ?? null, prHeadSha ?? null],
          transaction,
        },
      );
      return { written, replaced };
    });

    try {
      for (const [index, tempPath] of tempPaths.entries()) {
        await promoteTempFile(tempPath, mediaIds[index] ?? '');
      }
    } catch (error) {
      await sequelize.query(`DELETE FROM "artifacts" WHERE "id" = $1`, {
        bind: [committed.written.artifact.id],
      });
      await removeMediaFiles(mediaIds);
      throw error;
    }
    tempPaths.length = 0;

    await removeMediaFiles(committed.replaced.mediaIds).catch((error: unknown) => {
      console.error('Removing the files of a replaced proof failed; the sweep will retry', error);
    });
    return {
      ...committed.written,
      media: mediaIds.map((id, index) => ({
        id,
        frameId: committed.written.frames[index]?.id ?? '',
      })),
      replacedArtifactIds: committed.replaced.artifactIds,
    };
  });
  await removeTempFiles(tempPaths);
  if (result.ok) publishArtifact(result.value.artifact);
  return result;
};
