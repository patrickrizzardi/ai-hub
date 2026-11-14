import type { SshUntil } from '@shared/validation/SshAccess';

import type { SshAccess, SshAccessLevel } from '../api/types';
import { timeLeftLabel } from './grantClock';
import type { WaitsUntil } from './until';
import { untilWords, waitsOn, waitsTarget } from './until';

import type {
  LibraryChangeDetail,
  SshAccessSnapshot,
  SshAccessStanding,
} from '@shared/validation/LibraryChange';

/** An agent's request for SSH access, as the Inbox and the chat card read it. */
export type AccessRequest = Extract<LibraryChangeDetail, { kind: 'sshAccess' }>;

export const isAccessRequest = (detail: LibraryChangeDetail): detail is AccessRequest =>
  detail.kind === 'sshAccess';

const HOUR = 3_600_000;

/** What an agent holds at a moment, as a grant clock reads it. */
export type Holding =
  | { readonly kind: 'none' }
  | { readonly kind: 'noLimit' }
  | { readonly kind: 'timed'; readonly endsAt: number; readonly msLeft: number }
  /** Until a board card or plan is done: only a live grant row says so; a snapshot (a request's "now") has no card. */
  | { readonly kind: 'waits'; readonly until: WaitsUntil };

/** A snapshot as it holds at `now`: a grant whose time has passed is no access, whatever the read says. */
export const holdingOf = (
  snapshot: Pick<SshAccessSnapshot, 'kind' | 'expiresAt'>,
  now: number,
): Holding => {
  if (snapshot.kind === null) {
    return { kind: 'none' };
  }
  if (snapshot.expiresAt === null) {
    return { kind: 'noLimit' };
  }
  const endsAt = Date.parse(snapshot.expiresAt);
  return endsAt <= now ? { kind: 'none' } : { kind: 'timed', endsAt, msLeft: endsAt - now };
};

/** A live grant row as it holds at `now`: a revoked or lapsed one, or none, is no access. */
export const holdingOfAccess = (access: SshAccess | null, now: number): Holding => {
  if (access === null || access.revokedAt !== null) {
    return { kind: 'none' };
  }
  if (waitsOn(access.until)) {
    return { kind: 'waits', until: access.until };
  }
  return holdingOf({ kind: access.kind, expiresAt: access.expiresAt }, now);
};

/** When access ends: at a time (ms), never, or when a card or plan is done (not known from the clock). */
type End = number | 'noLimit' | 'waits';

/** How far into the future a holding reaches in ms; infinite for no limit, null when only a card or plan says. */
const reach = (holding: Holding, now: number): number | null => {
  if (holding.kind === 'none') {
    return 0;
  }
  if (holding.kind === 'noLimit') {
    return Number.POSITIVE_INFINITY;
  }
  return holding.kind === 'waits' ? null : holding.endsAt - now;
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
  if (base.kind === 'timed' && (end === 'noLimit' || (end !== 'waits' && base.endsAt < end))) {
    return { kind: 'baseEndsFirst', endsAt: base.endsAt };
  }
  return { kind: 'base', holding: base };
};

/** What a running layer returns to when it ends: the base underneath, if that is still there by then. */
export const layerReturns = (layer: SshAccess, base: SshAccess | null, now: number): Returns => {
  const end = ((): End => {
    if (waitsOn(layer.until)) {
      return 'waits';
    }
    return layer.expiresAt === null ? 'noLimit' : Date.parse(layer.expiresAt);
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
    return until.kind === 'none' ? 'noLimit' : 'waits';
  })();
  const requestedReach = ((): number | null => {
    if (end === 'noLimit') {
      return Number.POSITIVE_INFINITY;
    }
    return end === 'waits' ? null : end - now;
  })();
  const nowIsTemporary = standing.effective.kind === 'layer' && current.kind !== 'none';
  return {
    now: current,
    nowIsTemporary,
    nowReturns: nowIsTemporary
      ? returnsTo(base, current.kind === 'timed' ? current.endsAt : 'noLimit')
      : null,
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

/** What an agent holds, in a few words for a list row. */
export const holdingWord = (holding: Holding): string => {
  if (holding.kind === 'none') {
    return 'no access';
  }
  if (holding.kind === 'waits') {
    return `until ${waitsTarget(holding.until)} is done`;
  }
  return holding.kind === 'noLimit' ? 'standing' : timeLeftLabel(holding.msLeft);
};

/** What the chat waits for: the time the waiting call stops, as a clock time, or null for no wait. */
export const chatWaitUntil = (request: AccessRequest): number | null =>
  request.proposed.chatUntil === null ? null : Date.parse(request.proposed.chatUntil);
