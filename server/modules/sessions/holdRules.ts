/*
 * Who may hold and who may release a session: the rules of Pause, Stop and Kill's holds as pure
 * functions (shared/validation/AgentControls.ts says what the verbs do), so sessions/turns.ts
 * (in memory) and sessions/pause.ts (stored) apply the same ones.
 *
 * A session carries up to two holds at once, each recorded as set by its owner:
 *  - owner  the owner's: his per-agent Pause or Stop. The owner-wide hold (Pause all, Stop all,
 *           turns.ts pausedAll) is a third, separate one with the same rights as this one
 *  - agent  an agent's: a lead's pause_agent or stop_agent
 * and is held while any stands. The owner's hold wins: an agent's release, however high the lead,
 * leaves a session the owner holds held; the agent's own hold is then released, so once the owner
 * lets go the session runs.
 *
 * Releases, by who releases:
 *  - agent       resume_agent: the agent's hold only
 *  - owner       the owner's per-agent Resume: both holds, since the owner can release anything
 *  - ownerWide   Resume all: the owner's holds only; an agent's stays
 *  - kill        the owner's Kill clears both; a lead's kill_agent clears the agent's only
 */

export interface HoldFlags {
  owner: boolean;
  agent: boolean;
}

export type Holder = keyof HoldFlags;

export type Release = 'agent' | 'owner' | 'ownerWide' | 'killByOwner' | 'killByAgent';

export const NO_HOLDS: HoldFlags = { owner: false, agent: false };

export const isHeld = ({ owner, agent }: HoldFlags): boolean => owner || agent;

// The holds after `by` sets its own; setting one already standing changes nothing.
export const placeHold = (flags: HoldFlags, by: Holder): HoldFlags => ({ ...flags, [by]: true });

// The holds left after `by` releases (see the header).
export const releaseHold = (flags: HoldFlags, by: Release): HoldFlags => {
  switch (by) {
    case 'agent':
    case 'killByAgent':
      return { ...flags, agent: false };
    case 'ownerWide':
      return { ...flags, owner: false };
    case 'owner':
    case 'killByOwner':
      return NO_HOLDS;
    default: {
      const unhandled: never = by;
      throw new TypeError(`Unhandled release ${String(unhandled)}`);
    }
  }
};

// Whose hold the session stays under after a release: the owner's when he holds it, whether through
// the session's own flag or the owner-wide hold; else the agent's; null when none stands.
export const holdingParty = (flags: HoldFlags, ownerWide: boolean): Holder | null => {
  if (flags.owner || ownerWide) return 'owner';
  return flags.agent ? 'agent' : null;
};
