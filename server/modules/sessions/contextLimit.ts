import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import type { ContinuePastContextLimit } from '../../../shared/validation/Agent';

/*
 * The context limit's refusal for dispatch_agent's continue path (hubOps.ts resolveRequest). A
 * session is over the limit once the hub has nudged it (sessions.contextNudgedAt is set the first
 * time its context reaches the context size setting), and its agent's continuePastContextLimit
 * says whether a dispatcher may keep sending to such a session. When it is 'refused' the send is
 * refused with the session's last checklist and the advice below.
 *
 * Only this path: the user's own chat, the hub's wake-up messages and consult sends never ask.
 */

// The advice every refusal ends with, word for word.
export const FRESH_AGENT_ADVICE =
  'dispatch a fresh agent: carry forward state, not done and traps; drop done history unless the new work depends on it.';

export const NO_CHECKLIST_TEXT =
  'The session has no checklist: none of its closed runs wrote a reply.';

export interface ContextLimitTarget {
  sessionId: string;
  // sessions.contextNudgedAt is set
  contextNudged: boolean;
  continuePastContextLimit: ContinuePastContextLimit;
}

// The reply of the session's latest closed run that wrote one; null when no run did. One indexed
// read (runs_sessionId_id), made only for a session being refused.
export const lastChecklistOf = async (sessionId: string): Promise<string | null> => {
  const run = await Run.findOne({
    attributes: ['reply'],
    where: { sessionId, endedAt: { [Op.ne]: null }, reply: { [Op.regexp]: '\\S' } },
    order: [['id', 'DESC']],
  });
  return run?.reply ?? null;
};

// Why the dispatcher may not send to the session, or null when it may. A session not over the limit
// or whose agent allows continuing costs nothing beyond the two values already read.
export const contextLimitRefusal = async (target: ContextLimitTarget): Promise<string | null> => {
  if (!target.contextNudged || target.continuePastContextLimit !== 'refused') return null;
  const checklist = await lastChecklistOf(target.sessionId);
  return [
    `session ${target.sessionId} is over the context limit and its agent may not continue past it.`,
    checklist === null ? NO_CHECKLIST_TEXT : `Its last checklist:\n${checklist}`,
    FRESH_AGENT_ADVICE,
  ].join('\n\n');
};
