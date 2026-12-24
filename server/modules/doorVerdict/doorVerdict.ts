import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { publishRowUpdated } from '../library/rowUpdated';
import { WorktreeError } from '../worktrees/errors';
import { asGithub, gitTokenOf, repoProjectOf } from '../worktrees/project';
import { touchedEntries } from './touched';
import { notifyVerdictSaved } from './verdictSaved';
import { isProofDrive } from './frontEndProof';
import { decideVerdict } from './decide';
import { waivedKinds } from './manifest';
import { DoorVerdictError } from './errors';
import { readChangedFiles, readCi, readPullRequest, readReadinessFacts } from './gather';
import { CHANGED_FILES_KEPT, drivesAt, saveVerdict, storedVerdicts } from './store';

/*
 * The door verdict of a pull request (shared/validation/DoorVerdict.ts has the contract),
 * computed on demand (and by the sweep, sweep.ts): read the pull request, then everything else at the head commit it named, then
 * read the pull request again, and store the verdict only when the head has not moved. Reads GitHub
 * with GET only and the hub's repository read-only; it merges nothing, and no path in this module
 * can (door-verdict-no-merge.test.ts holds it to that). A stored verdict is pushed to the owner as
 * a pullVerdict rowUpdated, after the row is saved.
 */

const projectOnGithub = async (
  userId: number,
  projectId: number,
): Promise<{ id: number; slug: string }> => {
  try {
    const project = asGithub(await repoProjectOf(userId, projectId));
    return { id: project.id, slug: project.slug };
  } catch (error) {
    if (error instanceof WorktreeError) throw new DoorVerdictError(error.message, 'notFound');
    throw error;
  }
};

const tokenOf = async (userId: number): Promise<string> => {
  try {
    return await gitTokenOf(userId);
  } catch (error) {
    if (error instanceof WorktreeError) throw new DoorVerdictError(error.message, 'unavailable');
    throw error;
  }
};

export const computeDoorVerdict = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<DoorVerdictView> => {
  const project = await projectOnGithub(userId, projectId);
  const token = await tokenOf(userId);
  const { pull, labels, changedFiles, body } = await readPullRequest(token, project.slug, prNumber);
  const { headSha } = pull;
  const [changed, ci, { map, manifest, protection, baseFiles }, drives] = await Promise.all([
    readChangedFiles(token, project.slug, prNumber, changedFiles),
    readCi(token, project.slug, headSha),
    readReadinessFacts({ userId, project, token, baseRef: pull.baseRef }),
    drivesAt(userId, project.id, prNumber, headSha),
  ]);
  const decision = decideVerdict({
    pull: {
      files: changed.files,
      filesComplete: changed.complete,
      labels,
      conflicted: pull.mergeable === false || pull.mergeableState === 'dirty',
    },
    ci,
    map,
    manifest,
    protection,
    baseFiles,
    baseRef: pull.baseRef,
    visitedRoutes: drives
      .filter(isProofDrive)
      .flatMap((drive) => drive.routes.map(({ route }) => route)),
  });
  const again = await readPullRequest(token, project.slug, prNumber);
  if (again.pull.headSha !== headSha) {
    throw new DoorVerdictError(
      `The pull request's head moved from ${headSha.slice(0, 7)} to ${again.pull.headSha.slice(0, 7)} while its verdict was read, so nothing was stored. Ask again.`,
      'conflict',
    );
  }
  if (again.pull.baseRef !== pull.baseRef) {
    throw new DoorVerdictError(
      `The pull request's base moved from ${pull.baseRef} to ${again.pull.baseRef} while its verdict was read, so nothing was stored. Ask again.`,
      'conflict',
    );
  }
  const saved = await saveVerdict({
    userId,
    projectId: project.id,
    prNumber,
    headSha,
    verdict: decision.verdict,
    reasons: decision.reasons,
    inputs: {
      prTitle: pull.title === '' ? null : pull.title,
      prBody: body === null || body.trim() === '' ? null : body,
      prState: pull.merged ? 'merged' : pull.state,
      baseRef: pull.baseRef,
      changedFileCount: changed.files.length,
      changedFiles: changed.files.slice(0, CHANGED_FILES_KEPT).map((file) => file.path),
      labels,
      ci: { checks: [...ci.checks], running: ci.running },
      waivedKinds: manifest.kind === 'ok' ? waivedKinds(manifest.mappings) : [],
      touchedEntries: touchedEntries(map, changed.files, drives),
      featureMap: {
        state: map.kind,
        entryIds: map.kind === 'ok' ? map.entries.map((entry) => entry.id) : [],
      },
      drives,
    },
  });
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'pullVerdict',
    row: {
      projectId: project.id,
      prNumber,
      verdict: {
        kind: saved.verdict,
        headSha: saved.headSha,
        computedAt: saved.computedAt,
        onOlderHead: false,
      },
    },
  });
  await notifyVerdictSaved({ userId, projectId: project.id, prNumber });
  return saved;
};

// The stored verdicts of a pull request, every head computed so far; the project must be the owner's.
export const storedDoorVerdicts = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<Array<DoorVerdictView>> => {
  await projectOnGithub(userId, projectId);
  return storedVerdicts(userId, projectId, prNumber);
};
