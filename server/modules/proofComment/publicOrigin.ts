export const PUBLIC_URL_ENV = 'HUB_PUBLIC_URL';

export type PublicOrigin = { ok: true; origin: string } | { ok: false; problem: string };

/*
 * The address the hub is reached at, which the proof comment's link starts with. It differs per
 * environment, so it is the one env var HUB_PUBLIC_URL (compose.yml sets it from HUB_DOMAIN). Read
 * on every call so a test can set it. Unset, empty or not an http(s) origin is a problem value and
 * the comment is not posted: the link is never guessed. Whether comments run at all differs between
 * dev and prod, so it is decided from APP_ENV here, not by another env var: a worktree's stack
 * copies HUB_DOMAIN and holds a real token, and must never comment on real pull requests.
 */
export const readPublicOrigin = (): PublicOrigin => {
  if (Bun.env['APP_ENV'] !== 'production') {
    return {
      ok: false,
      problem: 'APP_ENV is not production, so the hub posts no proof comments on pull requests',
    };
  }
  const given = (Bun.env[PUBLIC_URL_ENV] ?? '').trim();
  if (given === '') {
    return {
      ok: false,
      problem: `${PUBLIC_URL_ENV} is not set, so the hub posts no proof comments on pull requests`,
    };
  }
  const parsed = URL.parse(given);
  if (
    parsed === null ||
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return {
      ok: false,
      problem: `${PUBLIC_URL_ENV} must be an http or https address with no path, such as https://hub.example.com, so the hub posts no proof comments on pull requests`,
    };
  }
  return { ok: true, origin: parsed.origin };
};

export const proofPageUrl = (origin: string, projectId: number, prNumber: number): string =>
  `${origin}/projects/${projectId}/pulls/${prNumber}`;
