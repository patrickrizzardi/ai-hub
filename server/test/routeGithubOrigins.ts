export const GITHUB_API_ORIGIN = 'https://api.github.com';

export const GITHUB_LOG_STORAGE_ORIGIN = 'https://productionresultssa1.blob.core.windows.net';

const MOVED_ORIGINS = [GITHUB_API_ORIGIN, GITHUB_LOG_STORAGE_ORIGIN];

export const routeGithubOrigins = (target: string): (() => void) => {
  const realFetch = globalThis.fetch;
  const moved = (address: string): string => {
    const origin = MOVED_ORIGINS.find((candidate) => address.startsWith(`${candidate}/`));
    return origin === undefined ? address : `${target}${address.slice(origin.length)}`;
  };
  const routedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof input === 'string') return realFetch(moved(input), init);
    if (input instanceof URL) return realFetch(moved(input.href), init);
    const address = moved(input.url);
    return realFetch(address === input.url ? input : new Request(address, input), init);
  }) as typeof fetch;
  globalThis.fetch = routedFetch;
  return () => {
    if (globalThis.fetch === routedFetch) globalThis.fetch = realFetch;
  };
};
