import type { GithubApi } from './client';

export const USAGE_LOG_EVERY_MS = 10 * 60_000;

export const usageLine = (api: GithubApi): string | null => {
  const usage = api.usage();
  const callers = Object.entries(usage.lastHour)
    .filter(([, counts]) => counts.spent + counts.free + counts.refused > 0)
    .toSorted(([, first], [, second]) => second.spent - first.spent)
    .map(
      ([caller, counts]) =>
        `${caller} spent ${counts.spent} free ${counts.free} refused ${counts.refused}`,
    );
  if (callers.length === 0) return null;
  const left =
    usage.remaining === null ? 'unknown' : `${usage.remaining} of ${usage.limit ?? 'unknown'}`;
  return `GitHub usage, last hour: ${callers.join('; ')}. Background spent ${usage.backgroundSpentLastHour} of ${usage.backgroundHourlyCap}. Requests left this hour: ${left}.`;
};

export const startGithubUsageLog = (api: GithubApi): (() => void) => {
  const timer = setInterval(() => {
    const line = usageLine(api);
    if (line !== null) console.log(line);
  }, USAGE_LOG_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
};
