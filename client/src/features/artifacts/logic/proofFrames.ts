export const proofMediaUrl = (mediaId: string): string =>
  `/api/v1/media/proof/${encodeURIComponent(mediaId)}`;

export const formatClock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return `${minutes}:${rest}`;
};

export type RepoRender = 'markdown' | 'html' | 'text';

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
