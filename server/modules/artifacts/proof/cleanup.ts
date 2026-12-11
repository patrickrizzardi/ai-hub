import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import { PROOF_RETENTION_DAYS } from '../../../../shared/validation/Artifact';
import { asBackground } from '../../github/callContext';
import { githubApi } from '../../github/client';
import { WorktreeError } from '../../worktrees/errors';
import { gitProjectOf, gitTokenOf } from '../../worktrees/project';
import { removeMediaFiles, sweepProofFiles } from './files';

const DAY_MS = 24 * 60 * 60_000;
const SWEEP_INTERVAL_MS = 60 * 60_000;

export type PullState = { state: 'open' } | { state: 'closed'; closedAt: Date | null };

export interface PullRequestRef {
  userId: number;
  projectId: number;
  prNumber: number;
}

export type ReadPullState = (pullRequest: PullRequestRef) => Promise<PullState>;

interface PullAnswer {
  state?: string;
  closed_at?: string | null;
  merged_at?: string | null;
}

export const readPullStateFromGithub: ReadPullState = async ({ userId, projectId, prNumber }) => {
  const project = await gitProjectOf(userId, projectId);
  const token = await gitTokenOf(userId);
  const pull = await githubApi.request<PullAnswer>(
    token,
    'GET',
    `/repos/${project.slug}/pulls/${prNumber}`,
  );
  if (pull.state !== 'closed') return { state: 'open' };
  const closedText = pull.closed_at ?? pull.merged_at ?? null;
  return { state: 'closed', closedAt: closedText === null ? null : new Date(closedText) };
};

export interface CleanupResult {
  closedRecorded: number;
  proofsDeleted: number;
  filesRemoved: number;
  orphanMediaRemoved: number;
  staleTempRemoved: number;
  pullRequestsUnreadable: number;
}

interface OpenProofKey {
  userId: number;
  projectId: number;
  prNumber: number;
}

const readPullStateOrNull = async (
  key: OpenProofKey,
  readPullState: ReadPullState,
): Promise<PullState | null> => {
  try {
    return await readPullState(key);
  } catch (error) {
    const reason = error instanceof WorktreeError ? error.message : String(error);
    console.warn(
      `Proof retention: PR #${key.prNumber} of project ${key.projectId} left out (${reason})`,
    );
    return null;
  }
};

const recordClosedPullRequests = async (
  now: Date,
  readPullState: ReadPullState,
): Promise<{ closedRecorded: number; unreadable: number }> => {
  const keys = await sequelize.query<OpenProofKey>(
    `SELECT DISTINCT a."userId", a."projectId", p."prNumber"
       FROM "artifactProofs" p JOIN "artifacts" a ON a."id" = p."artifactId"
      WHERE p."prNumber" IS NOT NULL AND p."prClosedAt" IS NULL AND a."projectId" IS NOT NULL`,
    { type: QueryTypes.SELECT },
  );
  let closedRecorded = 0;
  let unreadable = 0;
  for (const key of keys) {
    const pull = await readPullStateOrNull(key, readPullState);
    if (pull === null) {
      unreadable += 1;
      continue;
    }
    if (pull.state === 'open') continue;
    const [, meta] = (await sequelize.query(
      `UPDATE "artifactProofs" p SET "prClosedAt" = $4
         FROM "artifacts" a
        WHERE a."id" = p."artifactId" AND a."userId" = $1 AND a."projectId" = $2
          AND p."prNumber" = $3 AND p."prClosedAt" IS NULL`,
      { bind: [key.userId, key.projectId, key.prNumber, pull.closedAt ?? now] },
    )) as [unknown, { rowCount?: number }];
    closedRecorded += meta.rowCount ?? 0;
  }
  return { closedRecorded, unreadable };
};

const deleteDueProofs = async (
  now: Date,
): Promise<{ proofsDeleted: number; filesRemoved: number }> => {
  const cutoff = new Date(now.getTime() - PROOF_RETENTION_DAYS * DAY_MS);
  const deleted = await sequelize.transaction(async (transaction) => {
    const due = await sequelize.query<{ artifactId: string }>(
      `SELECT p."artifactId" FROM "artifactProofs" p JOIN "artifacts" a ON a."id" = p."artifactId"
        WHERE p."prClosedAt" <= $1
           OR ((p."prNumber" IS NULL OR a."projectId" IS NULL) AND p."recordedAt" <= $1)
        FOR UPDATE OF p`,
      { bind: [cutoff], type: QueryTypes.SELECT, transaction },
    );
    const artifactIds = due.map((row) => row.artifactId);
    if (artifactIds.length === 0) return { artifactIds, media: [] };
    const media = await sequelize.query<{ id: string }>(
      `SELECT "id" FROM "artifactProofMedia" WHERE "artifactId" = ANY($1::uuid[])`,
      { bind: [artifactIds], type: QueryTypes.SELECT, transaction },
    );
    await sequelize.query(`DELETE FROM "artifacts" WHERE "id" = ANY($1::uuid[])`, {
      bind: [artifactIds],
      transaction,
    });
    return { artifactIds, media: media.map((row) => row.id) };
  });
  await removeMediaFiles(deleted.media);
  return { proofsDeleted: deleted.artifactIds.length, filesRemoved: deleted.media.length };
};

export const cleanupProof = async (
  now: Date = new Date(),
  readPullState: ReadPullState = readPullStateFromGithub,
): Promise<CleanupResult> => {
  const { closedRecorded, unreadable } = await recordClosedPullRequests(now, readPullState);
  const { proofsDeleted, filesRemoved } = await deleteDueProofs(now);
  const { orphanMediaRemoved, staleTempRemoved } = await sweepProofFiles(now);
  return {
    closedRecorded,
    proofsDeleted,
    filesRemoved,
    orphanMediaRemoved,
    staleTempRemoved,
    pullRequestsUnreadable: unreadable,
  };
};

export const startProofCleanup = (): (() => void) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number): void => {
    timer = setTimeout(() => void pass(), delayMs);
    timer.unref();
  };
  const pass = async (): Promise<void> => {
    try {
      await asBackground('proofCleanup', async () => cleanupProof());
    } catch (error) {
      console.error('The proof retention pass failed', error);
    }
    if (!stopped) schedule(SWEEP_INTERVAL_MS);
  };
  schedule(0);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
