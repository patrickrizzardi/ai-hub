import { GithubError, githubApi } from '../github/client';
import { entryAt, readBlob } from '../git/repoRead';
import { repoPath } from '../worktrees/paths';
import { branchPath, pullOf } from '../worktrees/github';
import type { PullSummary } from '../worktrees/github';
import { snapshotOf } from '../sessions/hubGitCi';
import { DoorVerdictError } from './errors';
import { readBaseFiles } from './baseFiles';
import type { BaseFilesFacts } from './baseFiles';
import { missingCommitProblem } from './heldCommit';
import type {
  ChangedFile,
  ChangedFileStatus,
  CiFacts,
  MapFacts,
  ManifestFacts,
  ProtectionFacts,
} from './decide';
import { readRequiredChecks } from './protection';
import { FEATURE_MAP_PATH, parseFeatureMap } from './featureMap';
import { parseManifest, VERIFICATION_MANIFEST_PATH } from './manifest';

/*
 * What the verdict reads, every read-only: the pull request, its changed files and labels from
 * GitHub (the owner's token, GET only), CI through hubGitCi.ts, and the feature map from the hub's
 * repository at the head commit (git/repoRead.ts). Every read after the pull request's is of the
 * head commit it named.
 */

interface LabelledPull {
  number: number;
  state?: string;
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
  labels?: Array<{ name?: string }>;
  changed_files?: number;
  body?: string | null;
}

export interface PullRead {
  pull: PullSummary;
  labels: Array<string>;
  changedFiles: number | null;
  body: string | null;
}

interface FileAnswer {
  filename?: string;
  status?: string;
  previous_filename?: string;
}

const refused = (error: unknown): DoorVerdictError => {
  if (error instanceof GithubError && error.kind === 'notFound') {
    return new DoorVerdictError(
      "GitHub has no such pull request in the project's repository",
      'notFound',
    );
  }
  if (error instanceof GithubError) {
    return new DoorVerdictError(
      `GitHub could not be read: ${error.message}`,
      'unavailable',
      error.kind,
    );
  }
  throw error;
};

export const readPullRequest = async (
  token: string,
  slug: string,
  prNumber: number,
): Promise<PullRead> => {
  try {
    const answer = await githubApi.request<LabelledPull>(
      token,
      'GET',
      `/repos/${slug}/pulls/${prNumber}`,
    );
    const pull = pullOf(answer);
    if (!/^[0-9a-f]{40,64}$/u.test(pull.headSha)) {
      throw new DoorVerdictError(
        'GitHub did not give the pull request a head commit',
        'unavailable',
      );
    }
    return {
      pull,
      labels: (answer.labels ?? []).flatMap((label) =>
        label.name === undefined ? [] : [label.name],
      ),
      changedFiles: answer.changed_files ?? null,
      body: answer.body ?? null,
    };
  } catch (error) {
    if (error instanceof DoorVerdictError) throw error;
    throw refused(error);
  }
};

const STATUSES: Record<string, ChangedFileStatus> = {
  added: 'added',
  modified: 'modified',
  changed: 'modified',
  removed: 'removed',
  renamed: 'renamed',
};

export const readChangedFiles = async (
  token: string,
  slug: string,
  prNumber: number,
  expected: number | null,
): Promise<{ files: Array<ChangedFile>; complete: boolean }> => {
  try {
    const page = await githubApi.list<FileAnswer>(
      token,
      `/repos/${slug}/pulls/${prNumber}/files?per_page=100`,
    );
    const files = page.items.flatMap((item): Array<ChangedFile> =>
      item.filename === undefined
        ? []
        : [
            {
              path: item.filename,
              status: STATUSES[item.status ?? ''] ?? 'other',
              previousPath: item.previous_filename ?? null,
            },
          ],
    );
    return { files, complete: !page.more && (expected === null || files.length >= expected) };
  } catch (error) {
    throw refused(error);
  }
};

export const readCi = async (token: string, slug: string, sha: string): Promise<CiFacts> => {
  try {
    const snapshot = await snapshotOf(token, slug, sha);
    return {
      checks: snapshot.checks.map((check) => ({ name: check.name, verdict: check.verdict })),
      running: snapshot.running,
    };
  } catch (error) {
    throw refused(error);
  }
};

export type RepoFileRead =
  { kind: 'ok'; text: string } | { kind: 'missing' } | { kind: 'unreadable'; problem: string };

/*
 * A file of the repository at the head commit, from the hub's repository. A commit the hub's
 * repository does not have yet is fetched once; one that is still missing (a fork's branch) leaves
 * the file unreadable, never absent: absent is only a repository that has no such file at a commit
 * the hub holds.
 */
export const readRepoFileAt = async (
  userId: number,
  projectId: number,
  sha: string,
  path: string,
): Promise<RepoFileRead> => {
  const missing = await missingCommitProblem(userId, projectId, sha, path);
  if (missing !== null) return { kind: 'unreadable', problem: missing };
  const repoDir = repoPath(projectId);
  const entry = await entryAt(repoDir, sha, path);
  if (entry === null) return { kind: 'missing' };
  if (entry.type !== 'blob') {
    return { kind: 'unreadable', problem: `${path} is not a file at this commit` };
  }
  const blob = await readBlob(repoDir, entry.oid);
  if (blob.truncated) return { kind: 'unreadable', problem: `${path} is too large to read` };
  return { kind: 'ok', text: blob.bytes.toString('utf8') };
};

export const readFeatureMap = async (
  userId: number,
  projectId: number,
  sha: string,
): Promise<MapFacts> => {
  const file = await readRepoFileAt(userId, projectId, sha, FEATURE_MAP_PATH);
  if (file.kind === 'missing') return file;
  if (file.kind === 'unreadable') return { kind: 'unreadable', problem: file.problem };
  const parsed = parseFeatureMap(file.text);
  return parsed.ok
    ? { kind: 'ok', entries: parsed.entries }
    : { kind: 'unreadable', problem: parsed.problem };
};

export const readManifest = async (
  userId: number,
  projectId: number,
  sha: string,
): Promise<ManifestFacts> => {
  const file = await readRepoFileAt(userId, projectId, sha, VERIFICATION_MANIFEST_PATH);
  if (file.kind === 'missing') return file;
  if (file.kind === 'unreadable') return { kind: 'unreadable', problem: file.problem };
  const parsed = parseManifest(file.text);
  return parsed.ok
    ? { kind: 'ok', mappings: parsed.mappings }
    : { kind: 'invalid', problem: parsed.problem };
};

export interface ReadinessFactsRead {
  manifest: ManifestFacts;
  protection: ProtectionFacts;
  map: MapFacts;
  baseFiles: BaseFilesFacts;
}

interface BranchAnswer {
  commit?: { sha?: string };
}

export const readBranchTip = async (
  token: string,
  slug: string,
  branch: string,
): Promise<string> => {
  try {
    const answer = await githubApi.request<BranchAnswer>(
      token,
      'GET',
      `/repos/${slug}/branches/${branchPath(branch)}`,
    );
    const sha = answer.commit?.sha ?? '';
    if (!/^[0-9a-f]{40,64}$/u.test(sha)) {
      throw new DoorVerdictError(`GitHub did not give ${branch} a tip commit`, 'unavailable');
    }
    return sha;
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'notFound') {
      throw new DoorVerdictError(`GitHub has no branch ${branch} in the repository`, 'notFound');
    }
    throw error;
  }
};

/*
 * The manifest and the declared check-definition files are the base branch's: they are what judges
 * a pull request, so a head that predates them (branched before the manifest landed) is judged by
 * them like any other. A pull request that changes them is a one-way door (decide.ts).
 */
export const readReadinessFacts = async ({
  userId,
  project,
  token,
  baseRef,
  sha,
}: {
  userId: number;
  project: { id: number; slug: string };
  token: string;
  baseRef: string;
  sha: string;
}): Promise<ReadinessFactsRead> => {
  try {
    const baseSha = await readBranchTip(token, project.slug, baseRef);
    const [manifest, protection, map, baseFiles] = await Promise.all([
      readManifest(userId, project.id, baseSha),
      readRequiredChecks(token, project.slug, baseRef),
      readFeatureMap(userId, project.id, sha),
      readBaseFiles(userId, project.id, baseSha),
    ]);
    return { manifest, protection, map, baseFiles };
  } catch (error) {
    throw refused(error);
  }
};
