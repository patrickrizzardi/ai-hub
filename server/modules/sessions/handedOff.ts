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
