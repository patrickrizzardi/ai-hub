import type { SshUntil } from '@shared/validation/SshUntil';

import type { SshAccess, SshAccessLevel } from '../api/types';
import { timeLeftLabel } from './grantClock';
import type { WaitsUntil } from './until';
import { untilWords, waitsOn, waitsTarget } from './until';

import type {
  LibraryChangeDetail,
  SshAccessChangeFields,
  SshAccessSnapshot,
  SshAccessStanding,
} from '@shared/validation/LibraryChange';

/** An agent's request for SSH access, as the Inbox and the chat card read it. */
export type AccessRequest = Extract<LibraryChangeDetail, { kind: 'sshAccess' }>;

export const isAccessRequest = (detail: LibraryChangeDetail): detail is AccessRequest =>
  detail.kind === 'sshAccess';

const HOUR = 3_600_000;

/** What an agent holds at a moment, as a grant clock reads it. `level` is null when it was not kept. */
export type Holding =
  | { readonly kind: 'none' }
  | { readonly kind: 'noLimit'; readonly level: SshAccessLevel | null }
  | {
      readonly kind: 'timed';
      readonly level: SshAccessLevel | null;
      readonly endsAt: number;
      readonly msLeft: number;
    }
  /** Until a board card or plan is done: the snapshot's or the grant's `until` names which. */
  | {
      readonly kind: 'waits';
      readonly level: SshAccessLevel | null;
      readonly until: WaitsUntil;
    }
  /** Access whose length was not kept: the grant it was read from is gone, and no time says otherwise. */
  | { readonly kind: 'unknown'; readonly level: SshAccessLevel | null };

/**
 * A snapshot or grant as it holds at `now`: a grant whose time has passed is no access, whatever the
 * read says. Its `until` says how it lasts; an hours grant ends at `expiresAt`. A snapshot with
 * access but no `until` (its grant was gone when the request was stored) is timed when `expiresAt`
 * is known and unknown otherwise, never "no limit". O(1).
 */
export const holdingOf = (
  snapshot: Pick<SshAccessSnapshot, 'kind' | 'expiresAt' | 'until' | 'level'>,
  now: number,
): Holding => {
  const { kind, expiresAt, until, level } = snapshot;
  if (kind === null) {
    return { kind: 'none' };
  }
  if (until !== null && waitsOn(until)) {
    return { kind: 'waits', level, until };
  }
  if (until?.kind === 'none') {
    return { kind: 'noLimit', level };
  }
  if (expiresAt === null) {
    return { kind: 'unknown', level };
  }
  const endsAt = Date.parse(expiresAt);
  return endsAt <= now ? { kind: 'none' } : { kind: 'timed', level, endsAt, msLeft: endsAt - now };
};

/** A live grant row as it holds at `now`: a revoked or lapsed one, or none, is no access. */
export const holdingOfAccess = (access: SshAccess | null, now: number): Holding =>
  access === null || access.revokedAt !== null ? { kind: 'none' } : holdingOf(access, now);

/** When access ends: at a time (ms), never, or not known from the clock (a card or plan is done, or the length was not kept). */
type End = number | 'noLimit' | 'offClock';

/** How far into the future a holding reaches in ms; infinite for no limit, null when the clock does not say. */
const reach = (holding: Holding, now: number): number | null => {
  if (holding.kind === 'none') {
    return 0;
  }
  if (holding.kind === 'noLimit') {
    return Number.POSITIVE_INFINITY;
  }
  return holding.kind === 'timed' ? holding.endsAt - now : null;
};

/** When a holding ends, as `returnsTo` compares it with the access underneath. */
const endOf = (holding: Exclude<Holding, { kind: 'none' }>): End => {
  if (holding.kind === 'noLimit') {
    return 'noLimit';
  }
  return holding.kind === 'timed' ? holding.endsAt : 'offClock';
};
/** Which way approving moves the agent: it holds access for longer (more), for less time (less), or the same. */
export type Direction = 'more' | 'less' | 'same';

/** What the agent goes back to when the temporary access ends. */
export type Returns =
  /** Nothing: the agent has no access underneath (no "returns" line, the footer says "then no access again"). */
  | { readonly kind: 'none' }
  /** The access underneath, standing or until a time or a card. */
  | { readonly kind: 'base'; readonly holding: Exclude<Holding, { kind: 'none' }> }
  /** The access underneath ends before the temporary access does, so there is nothing to go back to. */
  | { readonly kind: 'baseEndsFirst'; readonly endsAt: number };

export interface AccessSwap {
  /** What the agent holds now: the live layer, else the live base, else nothing. */
  readonly now: Holding;
  /** The access now is temporary (a layer from an earlier approval): approving replaces it. */
  readonly nowIsTemporary: boolean;
  /** What the temporary access now returns to, when it is a layer. */
  readonly nowReturns: Returns | null;
  /** When the requested access would end if approved now; null for no limit or until a card or plan is done. */
  readonly endsAt: number | null;
  readonly direction: Direction;
  readonly returns: Returns;
}

const returnsTo = (base: Holding, end: End): Returns => {
  if (base.kind === 'none') {
    return { kind: 'none' };
  }
  if (base.kind === 'timed' && (end === 'noLimit' || (end !== 'offClock' && base.endsAt < end))) {
    return { kind: 'baseEndsFirst', endsAt: base.endsAt };
  }
  return { kind: 'base', holding: base };
};

/** What a running layer returns to when it ends: the base underneath, if that is still there by then. */
export const layerReturns = (layer: SshAccess, base: SshAccess | null, now: number): Returns => {
  const end = ((): End => {
    if (layer.until.kind === 'none') {
      return 'noLimit';
    }
    return layer.expiresAt === null ? 'offClock' : Date.parse(layer.expiresAt);
  })();
  return returnsTo(holdingOfAccess(base, now), end);
};

/**
 * Which way a request of `requestedReach` moves an agent that holds `heldReach` (both from `reach`).
 * With one side unknown (a card or plan), only a side with no limit settles it; otherwise it reads
 * as a new timer, never as more or less.
 */
const directionOf = (requestedReach: number | null, heldReach: number | null): Direction => {
  if (heldReach === 0) {
    return 'more';
  }
  if (requestedReach === null || heldReach === null) {
    if (requestedReach === Number.POSITIVE_INFINITY) {
      return 'more';
    }
    return heldReach === Number.POSITIVE_INFINITY ? 'less' : 'same';
  }
  if (requestedReach > heldReach) {
    return 'more';
  }
  return requestedReach < heldReach ? 'less' : 'same';
};

/**
 * The "Now → If you approve" swap of a request at `now`: what the agent holds, what approving makes
 * (its hours counted from now), which way that moves it, and what it goes back to afterwards. The
 * base is what the agent returns to; approving writes a layer over it and keeps it. O(1).
 */
export const accessSwap = (
  standing: SshAccessStanding,
  until: SshUntil,
  now: number,
): AccessSwap => {
  const current = holdingOf(standing.effective, now);
  const base = holdingOf(standing.base, now);
  const end: End = ((): End => {
    if (until.kind === 'hours') {
      return now + until.hours * HOUR;
    }
    return until.kind === 'none' ? 'noLimit' : 'offClock';
  })();
  const requestedReach = ((): number | null => {
    if (end === 'noLimit') {
      return Number.POSITIVE_INFINITY;
    }
    return end === 'offClock' ? null : end - now;
  })();
  const nowIsTemporary = standing.effective.kind === 'layer' && current.kind !== 'none';
  return {
    now: current,
    nowIsTemporary,
    nowReturns: nowIsTemporary ? returnsTo(base, endOf(current)) : null,
    endsAt: typeof end === 'number' ? end : null,
    direction: directionOf(requestedReach, reach(current, now)),
    returns: returnsTo(base, end),
  };
};

/** What the level gives, in the words the cards use: "SSH observe access", "SSH admin access". */
export const accessWords = (level: SshAccessLevel): string => `SSH ${level} access`;

/** The request's own name says the time; this is the exact grant, level included, on the solid button. */
export const approveLabel = (until: SshUntil, level: SshAccessLevel): string => {
  if (until.kind === 'none') {
    return `Approve: ${accessWords(level)}, no limit`;
  }
  return until.kind === 'hours'
    ? `Approve: ${accessWords(level)} for ${until.hours} h`
    : `Approve: ${accessWords(level)} ${untilWords(until)}`;
};

/** The same, as a sentence about what happens, for the line by the buttons. */
export const approveEffect = (swap: AccessSwap, until: SshUntil, level: SshAccessLevel): string => {
  const words = accessWords(level);
  const span = untilWords(until);
  if (swap.returns.kind === 'none') {
    return until.kind === 'none'
      ? `${words} with no limit, until you revoke it.`
      : `${words} ${span}, then no access again.`;
  }
  if (swap.returns.kind === 'baseEndsFirst') {
    return `${words} ${span}; the access underneath ends first, so after that no access.`;
  }
  return `${words} ${span}, then back to the access it has now underneath.`;
};

const directionWords: Record<Direction, string> = {
  more: '▲ more access',
  less: '▼ less access',
  same: '= new timer',
};

/** The direction mark's words: a shape and a word, never colour alone. */
export const directionText = (direction: Direction): string => directionWords[direction];

const holdingLength = (holding: Exclude<Holding, { kind: 'none' }>): string => {
  if (holding.kind === 'waits') {
    return `until ${waitsTarget(holding.until)} is done`;
  }
  if (holding.kind === 'unknown') {
    return 'length unknown';
  }
  return holding.kind === 'noLimit' ? 'standing' : timeLeftLabel(holding.msLeft);
};

/** What an agent holds, in a few words for a list row: "no access", "observe, 2 h left", "admin, standing". */
export const holdingWord = (holding: Holding): string => {
  if (holding.kind === 'none') {
    return 'no access';
  }
  const length = holdingLength(holding);
  return holding.level === null ? length : `${holding.level}, ${length}`;
};

/** What the owner granted: the time they set on approving, else what the request asked for. */
export const grantedUntilOf = (proposed: SshAccessChangeFields): SshUntil =>
  proposed.grantedUntil ?? proposed.until;

/** For an approval the owner changed: what the agent asked for, as "access for 4 hours"; null when granted as asked. */
export const askedInsteadWords = (proposed: SshAccessChangeFields): string | null =>
  proposed.grantedUntil === undefined ? null : `access ${untilWords(proposed.until)}`;

/** What the chat waits for: the time the waiting call stops, as a clock time, or null for no wait. */
export const chatWaitUntil = (request: AccessRequest): number | null =>
  request.proposed.chatUntil === null ? null : Date.parse(request.proposed.chatUntil);
