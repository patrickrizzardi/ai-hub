import Project from '../../database/models/Project';
import type { ArtifactFrameRepoView } from '../../../shared/validation/Artifact';
import { shortSha } from '../git/git';
import { resolveCommit } from '../git/resolveCommit';
import { BLOB_READ_CAP, entryAt, readBlob } from '../git/repoRead';
import { readable } from '../board/triggers';
import { defaultTip } from '../worktrees/shared';
import { repoPath } from '../worktrees/paths';
import { repoProjectFrom } from '../worktrees/project';

export interface RepoLink {
  projectId: number | null;
  path: string;
  ref: string | null;
}

export interface RepoFile {
  content: string;
  repo: ArtifactFrameRepoView;
}

const SYMLINK_MODE = '120000';
const BINARY_SNIFF_BYTES = 8000;
const utf8 = new TextDecoder('utf-8', { fatal: true });

const refText = (ref: string | null): string =>
  ref === null ? "the project's default branch" : `ref ${JSON.stringify(ref)}`;

const answer = (
  link: RepoLink,
  projectName: string | null,
  outcome: { sha: string | null; problem: string } | { sha: string; content: string },
): RepoFile => ({
  content: 'content' in outcome ? outcome.content : '',
  repo: {
    projectId: link.projectId,
    projectName,
    path: link.path,
    ref: link.ref,
    sha: outcome.sha,
    problem: 'problem' in outcome ? outcome.problem : null,
  },
});

const fileAt = async (
  link: RepoLink,
  projectName: string,
  repoDir: string,
  sha: string,
): Promise<RepoFile> => {
  const where = `${JSON.stringify(link.path)} at ${refText(link.ref)} (commit ${shortSha(sha)})`;
  const refused = (why: string): RepoFile =>
    answer(link, projectName, { sha, problem: `${where} ${why}` });
  const entry = await entryAt(repoDir, sha, link.path);
  if (entry === null) {
    return answer(link, projectName, { sha, problem: `Nothing at path ${where}` });
  }
  if (entry.type === 'tree') return refused('is a folder; a repo frame shows one file');
  if (entry.type === 'commit') return refused('is a submodule, not a file');
  if (entry.mode === SYMLINK_MODE) return refused('is a symlink; the hub does not follow it');
  const { bytes, truncated } = await readBlob(repoDir, entry.oid);
  if (truncated) {
    return refused(`is over the ${BLOB_READ_CAP / (1024 * 1024)} MB read cap, so it is not shown`);
  }
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return refused('is a binary file');
  try {
    return answer(link, projectName, { sha, content: utf8.decode(bytes) });
  } catch {
    return refused('is not UTF-8 text');
  }
};

export const readRepoLink = async (userId: number, link: RepoLink): Promise<RepoFile> => {
  if (link.projectId === null) {
    return answer(link, null, {
      sha: null,
      problem: 'The project this frame pointed at was deleted',
    });
  }
  try {
    const row = await Project.findOne({ where: { id: link.projectId, userId } });
    if (row === null) {
      return answer(link, null, { sha: null, problem: `No project ${link.projectId}` });
    }
    const unreadable = (why: string): RepoFile =>
      answer(link, row.name, {
        sha: null,
        problem: `${why} (path ${JSON.stringify(link.path)} at ${refText(link.ref)})`,
      });
    if (!readable(row)) {
      return unreadable(
        `The hub has no repository of project ${row.name} that it can read (the project is ${row.status === 'ready' ? 'not on the hub layout yet' : row.status})`,
      );
    }
    if (link.ref === null) {
      const tip = await defaultTip(row.id, row.githubUrl !== null);
      if (tip === null) {
        return unreadable(`The repository of project ${row.name} has no commit yet`);
      }
      return await fileAt(link, row.name, repoPath(row.id), tip);
    }
    const resolved = await resolveCommit(repoProjectFrom(row), link.ref);
    if (!resolved.ok) return unreadable(resolved.problem.replace(/\.$/u, ''));
    return await fileAt(link, row.name, resolved.repoDir, resolved.sha);
  } catch (error) {
    console.error(
      `Reading repo frame file ${link.path} of project ${link.projectId} failed`,
      error,
    );
    return answer(link, null, {
      sha: null,
      problem: 'Git could not read the file; try again later',
    });
  }
};
