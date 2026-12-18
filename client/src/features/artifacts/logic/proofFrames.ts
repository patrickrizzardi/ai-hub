import type { FrameKind } from '@shared/validation/Artifact';

import type { RepoLink } from '../api/types';

export const proofMediaUrl = (mediaId: string): string =>
  `/api/v1/media/proof/${encodeURIComponent(mediaId)}`;

export const formatClock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return `${minutes}:${rest}`;
};

export type RepoRender = 'markdown' | 'html' | 'text';

export type PageKind = RepoRender | 'screenshot' | 'video' | 'api-exchanges' | 'repoProblem';

export const READ_FAILED_PROBLEM = 'Git could not read the file; try again later';
const MISSING_PATH_PROBLEM = 'Nothing at path';

export const pageKindOf = (frame: {
  readonly kind: FrameKind;
  readonly repo: Pick<RepoLink, 'path' | 'problem'> | null;
}): PageKind => {
  if (frame.kind === 'repo') {
    return frame.repo === null || frame.repo.problem !== null
      ? 'repoProblem'
      : repoRenderOf(frame.repo.path);
  }
  return frame.kind;
};

export const repoRefWords = (ref: string | null): string => ref ?? 'default branch';

export const repoProblemNote = (repo: RepoLink): string | null => {
  if (repo.projectId === null) {
    return 'Nothing to open. The frame stays so its marks are kept.';
  }
  if (repo.sha === null) {
    return null;
  }
  const resolves = `The ref still resolves, to commit ${shortSha(repo.sha)}.`;
  return repo.problem?.startsWith(MISSING_PATH_PROBLEM) === true
    ? `The file was moved or deleted on ${repoRefWords(repo.ref)} after this frame was made. ${resolves}`
    : resolves;
};

export const repoRenderOf = (path: string): RepoRender => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    return 'markdown';
  }
  if (name.endsWith('.html') || name.endsWith('.htm')) {
    return 'html';
  }
  return 'text';
};

export const shortSha = (sha: string): string => sha.slice(0, 7);

export type HeadStanding = 'current' | 'older' | 'unknown';

export const headStandingOf = (
  proofHeadSha: string | null,
  newestHeadSha: string | null,
): HeadStanding => {
  if (proofHeadSha === null || newestHeadSha === null) {
    return 'unknown';
  }
  const [shorter, longer] =
    proofHeadSha.length <= newestHeadSha.length
      ? [proofHeadSha, newestHeadSha]
      : [newestHeadSha, proofHeadSha];
  return longer.startsWith(shorter) ? 'current' : 'older';
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
