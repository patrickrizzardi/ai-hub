import type { SshAccess, SshAccessLevel } from '../api/types';
import { timeLeftLabel } from './grantClock';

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
  | { readonly kind: 'timed'; readonly endsAt: number; readonly msLeft: number };

/** A snapshot as it holds at `now`: a grant whose time has passed is no access, whatever the read says. */
export const holdingOf = (snapshot: SshAccessSnapshot, now: number): Holding => {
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
  return holdingOf({ kind: access.kind, expiresAt: access.expiresAt }, now);
};

/** How far into the future a holding reaches: none is 0, no limit is infinite. */
const reach = (holding: Holding, now: number): number => {
  if (holding.kind === 'none') {
    return 0;
  }
  return holding.kind === 'noLimit' ? Number.POSITIVE_INFINITY : holding.endsAt - now;
};

/** Which way approving moves the agent: it holds access for longer (more), for less time (less), or the same. */
export type Direction = 'more' | 'less' | 'same';

/** What the agent goes back to when the temporary access ends. */
export type Returns =
  /** Nothing: the agent has no access underneath (no "returns" line, the footer says "then no access again"). */
  | { readonly kind: 'none' }
  /** The access underneath, standing or until a time. */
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
  /** When the requested access would end if approved now; null for no limit. */
  readonly endsAt: number | null;
  readonly direction: Direction;
  readonly returns: Returns;
}

const returnsTo = (base: Holding, endsAt: number | null): Returns => {
  if (base.kind === 'none') {
    return { kind: 'none' };
  }
  if (base.kind === 'timed' && (endsAt === null || base.endsAt < endsAt)) {
    return { kind: 'baseEndsFirst', endsAt: base.endsAt };
  }
  return { kind: 'base', holding: base };
};

/** What a running layer returns to when it ends: the base underneath, if that is still there by then. */
export const layerReturns = (layer: SshAccess, base: SshAccess | null, now: number): Returns =>
  returnsTo(
    holdingOfAccess(base, now),
    layer.expiresAt === null ? null : Date.parse(layer.expiresAt),
  );

/**
 * The "Now → If you approve" swap of a request at `now`: what the agent holds, what approving makes
 * (its hours counted from now), which way that moves it, and what it goes back to afterwards. The
 * base is what the agent returns to; approving writes a layer over it and keeps it. O(1).
 */
export const accessSwap = (
  standing: SshAccessStanding,
  hours: number | null,
  now: number,
): AccessSwap => {
  const current = holdingOf(standing.effective, now);
  const base = holdingOf(standing.base, now);
  const endsAt = hours === null ? null : now + hours * HOUR;
  const requested = endsAt === null ? Number.POSITIVE_INFINITY : endsAt - now;
  const held = reach(current, now);
  let direction: Direction = 'same';
  if (requested > held) {
    direction = 'more';
  } else if (requested < held) {
    direction = 'less';
  }
  const nowIsTemporary = standing.effective.kind === 'layer' && current.kind !== 'none';
  return {
    now: current,
    nowIsTemporary,
    nowReturns: nowIsTemporary
      ? returnsTo(base, current.kind === 'timed' ? current.endsAt : null)
      : null,
    endsAt,
    direction,
    returns: returnsTo(base, endsAt),
  };
};

/** What the level gives, in the words the cards use: "SSH observe access", "SSH admin access". */
export const accessWords = (level: SshAccessLevel): string => `SSH ${level} access`;

/** The request's own name says the hours; this is the exact grant, level included, on the solid button. */
export const approveLabel = (hours: number | null, level: SshAccessLevel): string =>
  hours === null
    ? `Approve: ${accessWords(level)}, no limit`
    : `Approve: ${accessWords(level)} for ${hours} h`;

/** The same, as a sentence about what happens, for the line by the buttons. */
export const approveEffect = (
  swap: AccessSwap,
  hours: number | null,
  level: SshAccessLevel,
): string => {
  const words = accessWords(level);
  const span = hours === null ? 'with no limit' : `for ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  if (swap.returns.kind === 'none') {
    return hours === null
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
  return holding.kind === 'noLimit' ? 'standing' : timeLeftLabel(holding.msLeft);
};

/** What the chat waits for: the time the waiting call stops, as a clock time, or null for no wait. */
export const chatWaitUntil = (request: AccessRequest): number | null =>
  request.proposed.chatUntil === null ? null : Date.parse(request.proposed.chatUntil);
