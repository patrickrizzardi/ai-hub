import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import { hubSettings } from '../settings/hubSettings';

/*
 * The context limit's refusal for dispatch_agent's continue path (hubOps.ts resolveRequest). The
 * limit is the highest size in the "Nudge at" list (none listed, no limit): earlier sizes only
 * remind, and the "Then every" steps add no limit. A session is over it once nudged at that size or
 * above (sessions.contextNudgedLevel; nudged before levels were recorded counts as the first size).
 * With refuseContextLimitWorkers on, a dispatcher may not send to such a session when its agent is
 * a worker: one with no delegate line in the org chart. A lead's session continues. The send is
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
  contextNudgedLevel: number | null;
  // the session's agent has a delegate line in the org chart (org/reach.ts addressableTarget)
  leadsAgents: boolean;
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

// Why the dispatcher may not send to the session, or null when it may. The values already read with
// the session rule out most sends before the setting (a cached row) is read.
export const contextLimitRefusal = async (target: ContextLimitTarget): Promise<string | null> => {
  if (!target.contextNudged || target.leadsAgents) return null;
  const { refuseContextLimitWorkers, contextNudgeLevels } = await hubSettings();
  const limit = contextNudgeLevels.at(-1);
  if (!refuseContextLimitWorkers || limit === undefined) return null;
  const nudgedAt = target.contextNudgedLevel ?? contextNudgeLevels[0];
  if (nudgedAt === undefined || nudgedAt < limit) return null;
  const checklist = await lastChecklistOf(target.sessionId);
  return [
    `session ${target.sessionId} is over the context limit and its agent is a worker, which may not continue past it.`,
    checklist === null ? NO_CHECKLIST_TEXT : `Its last checklist:\n${checklist}`,
    FRESH_AGENT_ADVICE,
  ].join('\n\n');
};
