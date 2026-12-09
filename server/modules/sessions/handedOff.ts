import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';

/*
 * A session that was handed off (handOff.ts) no longer owns its work: its dispatcher's wait or
 * message addressed to it is refused with the successor's id, so the dispatcher goes on with that
 * one. Read from the stored column, so it holds after a restart. O(1) time and memory: one lookup.
 */
export const refuseHandedOff = async (sessionId: string): Promise<void> => {
  const row = await Session.findByPk(sessionId, { attributes: ['replacedBySessionId'] });
  const successor = row?.replacedBySessionId ?? null;
  if (successor !== null) {
    throw new HubToolError(`session ${sessionId} was handed off to ${successor}`);
  }
};

// The session a hand-off chain from this one ends at, read from the stored column so it holds after
// a restart (reports.ts liveEndOf is process memory); itself when it was never handed off.
export const liveEndStored = async (sessionId: string): Promise<string> => {
  const seen = new Set<string>([sessionId]);
  let live = sessionId;
  for (;;) {
    const row = await Session.findByPk(live, { attributes: ['replacedBySessionId'] });
    const next = row?.replacedBySessionId ?? null;
    if (next === null || seen.has(next)) return live;
    seen.add(next);
    live = next;
  }
};
