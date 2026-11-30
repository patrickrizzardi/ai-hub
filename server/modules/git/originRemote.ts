import { bare, fail, remoteUrl } from './repoGitRun';
import type { Remote } from './repoGitRun';

const ORIGIN_URL_KEY = 'remote.origin.url';

/*
 * Gives the repository an `origin` remote at the project's GitHub address, so a read-only command
 * in an agent's shell (`git ls-remote origin`) has an address to ask. The address is the bare
 * https URL, with no token: the hub's own fetch and push never read it (they are handed the address
 * and the scoped Authorization header, repoGitRun.ts), and the sandbox has no credential, so a shell
 * `git push` is refused by GitHub for lack of one and a private repository's ls-remote fails the
 * same way. The sandbox mounts the repository read-only, so only the hub writes this key. Written
 * only when it differs, so a fetch does not rewrite the config each time.
 */
export const setOriginUrl = async (
  remote: Remote,
  repoDir: string,
  slug: string,
): Promise<void> => {
  const url = remoteUrl(remote, slug);
  const current = await bare(repoDir, ['config', '--get', ORIGIN_URL_KEY]);
  if (current.ok && current.stdout.toString('utf8').trim() === url) return;
  const set = await bare(repoDir, ['config', '--replace-all', ORIGIN_URL_KEY, url], {
    writes: true,
  });
  if (!set.ok) fail(`config ${ORIGIN_URL_KEY}`, set);
};

// Takes the address away (a project's GitHub repository detached); a no-op when it is not there.
export const unsetOriginUrl = async (repoDir: string): Promise<void> => {
  const unset = await bare(repoDir, ['config', '--unset-all', ORIGIN_URL_KEY], { writes: true });
  // exit 5 is "no such key", the state wanted
  if (!unset.ok && unset.exitCode !== 5) fail(`config --unset-all ${ORIGIN_URL_KEY}`, unset);
};
