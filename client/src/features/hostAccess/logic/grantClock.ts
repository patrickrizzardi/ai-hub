import type { SshUntil } from '@shared/validation/SshAccess';

import type { SshAccess } from '../api/types';
import type { WaitsUntil } from './until';
import { waitsOn } from './until';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Under this much left the clock turns amber and its ticks go by five minutes. */
export const SOON_MS = 15 * MINUTE;
const SOON_TICK_MS = 5 * MINUTE;
/** A grant of 720 hours must not draw 720 ticks: past this many, each tick stands for several hours. */
const MAX_TICKS = 24;

/** The most hours the hub takes for a grant (ssh-access PUT, `hours` 1..720). */
export const MAX_GRANT_HOURS = 720;

export type TickState = 'gone' | 'part' | 'live';

export type GrantClock =
  /** No access: nothing was granted, or it was revoked. */
  | { readonly kind: 'none' }
  /** A grant with no end; the user revokes it. */
  | { readonly kind: 'noLimit' }
  /** A grant that ends when a board card or plan is done or cancelled; the hub ends it, not the clock. */
  | { readonly kind: 'waits'; readonly until: WaitsUntil }
  | {
      readonly kind: 'timed';
      readonly msLeft: number;
      readonly endsAt: number;
      /** Under 15 minutes left. */
      readonly soon: boolean;
      /** The grant clock: one tick per hour of the grant (per five minutes once `soon`), darkening as it runs. */
      readonly ticks: ReadonlyArray<TickState>;
    }
  /** The timer ran out while the page was open: access ended and the hub's live row is about to go. */
  | { readonly kind: 'ended'; readonly endedAt: number };

/**
 * One tick per `perTickMs` of the grant, with the ones already spent gone and the one running part
 * spent. `leftMs` is clamped to the grant's length, so a clock that is ahead of the hub's draws full.
 * O(ticks) time and memory, ticks at most MAX_TICKS.
 */
const tickStrip = (totalMs: number, leftMs: number, perTickMs: number): Array<TickState> => {
  const count = Math.max(1, Math.min(MAX_TICKS, Math.ceil(totalMs / perTickMs)));
  const each = totalMs / count;
  const spent = Math.min(Math.max(totalMs - leftMs, 0), totalMs);
  const wholeGone = Math.floor(spent / each);
  return Array.from({ length: count }, (_, position): TickState => {
    if (position < wholeGone) {
      return 'gone';
    }
    return position === wholeGone && spent % each > 0 ? 'part' : 'live';
  });
};

/**
 * What an agent's ssh grant reads as at `now`. Only a live base row grants: a revoked row (or none)
 * is no access. A timed grant is drawn as its clock; once under 15 minutes are left the strip is
 * redrawn for just those minutes, a tick per five. The hub is the authority on when access ends
 * (it answers live rows only); this says what the page shows between its reads.
 */
export const grantClock = (access: SshAccess | null, now: number): GrantClock => {
  if (access === null || access.revokedAt !== null) {
    return { kind: 'none' };
  }
  if (waitsOn(access.until)) {
    return { kind: 'waits', until: access.until };
  }
  if (access.expiresAt === null) {
    return { kind: 'noLimit' };
  }
  const endsAt = Date.parse(access.expiresAt);
  if (endsAt <= now) {
    return { kind: 'ended', endedAt: endsAt };
  }
  const msLeft = endsAt - now;
  const totalMs = Math.max(endsAt - Date.parse(access.createdAt), msLeft);
  const soon = msLeft < SOON_MS;
  return {
    kind: 'timed',
    msLeft,
    endsAt,
    soon,
    ticks: soon ? tickStrip(SOON_MS, msLeft, SOON_TICK_MS) : tickStrip(totalMs, msLeft, HOUR),
  };
};

/** The hours field's text as a whole number the hub takes (1..720), or null when it is not one. */
export const parseGrantHours = (text: string): number | null => {
  if (!/^\d+$/u.test(text.trim())) {
    return null;
  }
  const hours = Number(text);
  return hours >= 1 && hours <= MAX_GRANT_HOURS ? hours : null;
};

/** "2h 41m left" for the grant clock; a minute is the finest it shows. */
export const timeLeftLabel = (msLeft: number): string => {
  const minutes = Math.max(1, Math.ceil(msLeft / MINUTE));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return `${rest}m left`;
  }
  return rest === 0 ? `${hours}h left` : `${hours}h ${rest}m left`;
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** "17:40" for a moment today, "17:40 on 3 Dec" for another day, in the browser's time zone. */
export const endsLabel = (at: number, now: number): string => {
  const date = new Date(at);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === new Date(now).toDateString()) {
    return clock;
  }
  const month = date.toLocaleString('en-GB', { month: 'short' });
  return `${clock} on ${date.getDate()} ${month}`;
};

/**
 * The `until` to send when a live grant flips level, so the new grant ends as near as possible where
 * the old one would have. The hub restarts an hours timer on a flip, so the whole hours left are sent
 * (at least 1, at most 720; rounded down, so a flip never lengthens the access); a card or plan is
 * sent again as it was; no limit stays no limit. A clock with no grant sends no limit. O(1).
 */
export const untilToKeep = (clock: GrantClock): SshUntil => {
  if (clock.kind === 'waits') {
    return clock.until;
  }
  if (clock.kind !== 'timed') {
    return { kind: 'none' };
  }
  return {
    kind: 'hours',
    hours: Math.min(MAX_GRANT_HOURS, Math.max(1, Math.floor(clock.msLeft / HOUR))),
  };
};
