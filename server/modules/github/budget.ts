import type { CallContext } from './callContext';
import { tokenFingerprint } from './etagCache';
import { RollingCounter } from './rollingCounter';

export const BACKGROUND_RESERVE_REMAINING = 2_000;
export const BACKGROUND_HOURLY_CAP = 1_500;

const CALLERS_EXEMPT_FROM_HOURLY_CAP: ReadonlyArray<string> = ['releaseSweep', 'mergeEvent'];

interface RateWindow {
  remaining: number;
  limit: number;
  resetsAtMs: number;
}

export interface UsageSnapshot {
  lastHour: Record<string, { spent: number; free: number; refused: number }>;
  backgroundSpentLastHour: number;
  backgroundHourlyCap: number;
  remaining: number | null;
  limit: number | null;
}

const numberHeader = (headers: Headers, name: string): number | null => {
  const raw = headers.get(name);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

export class GithubBudget {
  private readonly windows = new Map<string, RateWindow>();
  private readonly counts = new RollingCounter();

  constructor(private readonly clock: () => number = Date.now) {}

  refusalFor(token: string, call: CallContext): string | null {
    if (!call.background) return null;
    const now = this.clock();
    const window = this.windows.get(tokenFingerprint(token));
    if (
      window !== undefined &&
      now < window.resetsAtMs &&
      window.remaining < BACKGROUND_RESERVE_REMAINING
    ) {
      this.counts.add(`${call.caller}:refused`, 1, now);
      return `GitHub has ${window.remaining} requests left this hour and the hub keeps ${BACKGROUND_RESERVE_REMAINING} for the owner's tools and pages, so its background work waits until ${new Date(window.resetsAtMs).toISOString()}`;
    }
    const spent = this.backgroundSpent(token, now);
    if (spent >= BACKGROUND_HOURLY_CAP && !CALLERS_EXEMPT_FROM_HOURLY_CAP.includes(call.caller)) {
      this.counts.add(`${call.caller}:refused`, 1, now);
      return `the hub's background work has used its ${BACKGROUND_HOURLY_CAP} GitHub requests for the last hour, so it waits for that to fall`;
    }
    return null;
  }

  recordAttempt(token: string, call: CallContext): void {
    const now = this.clock();
    this.counts.add(`${call.caller}:spent`, 1, now);
    if (call.background) this.counts.add(`background:${tokenFingerprint(token)}`, 1, now);
  }

  recordAnswer(token: string, call: CallContext, status: number, headers: Headers): void {
    const now = this.clock();
    if (status === 304) {
      this.counts.add(`${call.caller}:spent`, -1, now);
      this.counts.add(`${call.caller}:free`, 1, now);
      if (call.background) this.counts.add(`background:${tokenFingerprint(token)}`, -1, now);
    }
    const resource = headers.get('x-ratelimit-resource');
    if (resource !== null && resource !== 'core') return;
    const remaining = numberHeader(headers, 'x-ratelimit-remaining');
    const limit = numberHeader(headers, 'x-ratelimit-limit');
    const resetSeconds = numberHeader(headers, 'x-ratelimit-reset');
    if (remaining !== null && limit !== null && resetSeconds !== null) {
      this.windows.set(tokenFingerprint(token), {
        remaining,
        limit,
        resetsAtMs: resetSeconds * 1000,
      });
    }
  }

  usage(): UsageSnapshot {
    const now = this.clock();
    const lastHour: UsageSnapshot['lastHour'] = {};
    for (const key of this.counts.keys()) {
      const [caller = '', kind = ''] = key.split(':');
      if (kind !== 'spent' && kind !== 'free' && kind !== 'refused') continue;
      lastHour[caller] ??= { spent: 0, free: 0, refused: 0 };
      lastHour[caller][kind] = this.counts.sum(key, now);
    }
    const [window] = [...this.windows.values()];
    return {
      lastHour,
      backgroundSpentLastHour: this.counts
        .keys()
        .filter((key) => key.startsWith('background:'))
        .reduce((total, key) => total + this.counts.sum(key, now), 0),
      backgroundHourlyCap: BACKGROUND_HOURLY_CAP,
      remaining: window?.remaining ?? null,
      limit: window?.limit ?? null,
    };
  }

  private backgroundSpent(token: string, now: number): number {
    return this.counts.sum(`background:${tokenFingerprint(token)}`, now);
  }
}
