import { bare, fail, remoteUrl, tipOf } from './repoGitRun';
import type { Remote } from './repoGitRun';

const reviewRefOf = (pullNumber: number): string => `refs/review/pull/${pullNumber}`;

export const fetchPullHead = async (
  remote: Remote,
  repoDir: string,
  { slug, token, pullNumber }: { slug: string; token: string; pullNumber: number },
): Promise<string> => {
  const reviewRef = reviewRefOf(pullNumber);
  const result = await bare(
    repoDir,
    [
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      '--',
      remoteUrl(remote, slug),
      `+refs/pull/${pullNumber}/head:${reviewRef}`,
    ],
    { network: { remote, slug, token }, writes: true },
  );
  if (!result.ok) {
    fail(`fetch of pull request ${pullNumber} of ${slug}`, result, { token, remote: true });
  }
  const tip = await tipOf(repoDir, reviewRef);
  if (tip === null) throw new Error(`fetch of ${reviewRef} from ${slug} left no such ref`);
  return tip;
};
