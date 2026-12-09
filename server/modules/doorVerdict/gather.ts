import { GithubError, githubApi } from '../github/client';
import { repoGit } from '../git/repoGit';
import { entryAt, readBlob } from '../git/repoRead';
import { fetchProject } from '../worktrees/fetch';
import { repoPath } from '../worktrees/paths';
import { pullOf } from '../worktrees/github';
import type { PullSummary } from '../worktrees/github';
import { snapshotOf } from '../sessions/hubGitCi';
import { DoorVerdictError } from './errors';
import type { ChangedFile, ChangedFileStatus, CiFacts, MapFacts } from './decide';
import { FEATURE_MAP_PATH, parseFeatureMap } from './featureMap';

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
}

export interface PullRead {
  pull: PullSummary;
  labels: Array<string>;
  changedFiles: number | null;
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

/*
 * The feature map at the head commit. A commit the hub's repository does not have yet is fetched
 * once; one that is still missing (a fork's branch) leaves the map unreadable, never absent: absent
 * is only a repository that has no map at a commit the hub holds.
 */
export const readFeatureMap = async (
  userId: number,
  projectId: number,
  sha: string,
): Promise<MapFacts> => {
  const repoDir = repoPath(projectId);
  const held = async (): Promise<boolean> => {
    try {
      return (await repoGit.tipOf(repoDir, sha)) !== null;
    } catch {
      return false;
    }
  };
  if (!(await held())) {
    await fetchProject(userId, projectId);
    if (!(await held())) {
      return {
        kind: 'unreadable',
        problem: `The head commit is not in the hub's repository (a fork's branch, or a fetch that failed), so ${FEATURE_MAP_PATH} could not be read`,
      };
    }
  }
  const entry = await entryAt(repoDir, sha, FEATURE_MAP_PATH);
  if (entry === null) return { kind: 'missing' };
  if (entry.type !== 'blob') {
    return { kind: 'unreadable', problem: `${FEATURE_MAP_PATH} is not a file at this commit` };
  }
  const blob = await readBlob(repoDir, entry.oid);
  if (blob.truncated) {
    return { kind: 'unreadable', problem: `${FEATURE_MAP_PATH} is too large to read` };
  }
  const parsed = parseFeatureMap(blob.bytes.toString('utf8'));
  return parsed.ok
    ? { kind: 'ok', entries: parsed.entries }
    : { kind: 'unreadable', problem: parsed.problem };
};
