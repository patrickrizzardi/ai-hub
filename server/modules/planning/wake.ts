import type { LeadWake, PlanOutcome, PlanWait } from '../../../shared/validation/PlanSession';
import { sequelize } from '../../database/models';
import type BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import { dropWatchesOf, watchAs, watchInWrite } from '../board/watches';
import type { Write } from '../board/write';
import { runningSessionsOf } from '../sessions/liveAgents';
import type { SessionWrite } from './finish';
import { leadsOf } from './reads';

/*
 * How the lead a card waits on is woken: wakeLeads inside the write that blocks the card on the
 * lead, startLeadFor after it. Two callers: a planning session filing a confirmation card for its
 * leader (rapid.ts fileForLeader, through startLead), and a worker's accept that waits on its
 * leader's answer to its backbrief (board/backbrief.ts).
 */

// The question each wait is the answer to.
const WAIT_KEYS: Record<PlanWait, string> = { intent: 'R3', overlap: 'O1', command: 'O12' };

// What each wait is called in the message that opens a session the hub starts for a lead.
const WAITS_ON: Record<PlanWait, string> = {
  intent: 'proposed intent',
  overlap: 'overlap calls',
  command: 'proposed stop rules',
};

// The sessions woken by the card as it is blocked on the caller's lead, and how:
//  - running: every running session of a lead, and the run that dispatched the caller when it is a
//    lead's, each watching the card, so the hub's move into blocked wakes it now;
//  - with none running, ONE lead, the caller's nearest (leadsOf order), woken the same way through
//    its most recent work session in the card's project: it watches the card, and the wake (a hub
//    message, which resumes an idle stored session and is held for a paused one) goes out as the
//    write commits (resumed);
//  - a lead with no work session in the project is started one after the write (startLead), so the
//    answer is started here and the caller's outcome is amended if the start fails.
export const wakeLeads = async (
  write: Write,
  // the session the card is filed for: the planning session's run, or the accepting worker's
  caller: { userId: number; sessionId: string },
  leads: ReadonlyArray<number>,
  card: { id: number; projectId: number | null },
): Promise<{ wake: LeadWake; lead: number; projectId: number | null }> => {
  const run = await Session.findOne({
    attributes: ['parentSessionId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  const parent =
    run?.parentSessionId === null || run?.parentSessionId === undefined
      ? null
      : await Session.findOne({
          attributes: ['id', 'agentId'],
          where: { id: run.parentSessionId, userId: caller.userId },
          transaction: write.transaction,
        });
  const watch = async (sessionId: string): Promise<void> =>
    watchInWrite(write.transaction, caller.userId, sessionId, { kind: 'task', id: card.id });
  const running = new Set(leads.flatMap((lead) => runningSessionsOf(lead)));
  if (parent?.agentId !== null && parent?.agentId !== undefined && leads.includes(parent.agentId)) {
    running.add(parent.id);
  }
  // the project the card is filed in: where the lead's session is looked for and a new one started
  const { projectId } = card;
  const [nearest] = leads;
  if (nearest === undefined) throw new Error('A card for a lead needs a lead');
  if (running.size > 0) {
    for (const sessionId of running) await watch(sessionId);
    return { wake: 'running', lead: nearest, projectId };
  }
  const latest = await Session.findOne({
    attributes: ['id'],
    // only a work session can act on the card: a consult session has no hub tools, and a brief or
    // accept one is refused move_task until approved
    where: { userId: caller.userId, agentId: nearest, projectId, mode: 'work' },
    order: [
      ['updatedAt', 'DESC'],
      ['id', 'ASC'],
    ],
    transaction: write.transaction,
  });
  if (latest === null) return { wake: 'started', lead: nearest, projectId };
  await watch(latest.id);
  return { wake: 'resumed', lead: nearest, projectId };
};

// A lead has answered the card it was woken for: the sessions of the agents that lead the planner
// stop watching it, so the hub's own move that closes the card afterwards does not wake a lead for
// a turn with nothing left to do. Any other agent's watch on the card is its own business and
// stays. Inside the write that takes the answer in, before the card is closed.
export const endLeadWatches = async (
  ctx: Pick<SessionWrite, 'write' | 'caller'>,
  taskId: number,
): Promise<void> => {
  const { write, caller } = ctx;
  await dropWatchesOf(write.transaction, caller.userId, taskId, {
    agentIds: await leadsOf(caller.userId, caller.agentId),
  });
};

// What a card waits on its lead for, which the opening message of a started session names: a
// planning session's confirmation (its id, and what it waits on in words), or a worker's backbrief.
export type LeadWait =
  { kind: 'plan'; planSessionId: number; waitsOn: string } | { kind: 'backbrief' };

// What starts a session for a lead (sessions/leadStart.ts, set when the app is built: the sessions
// module reaches this one through the planning tools, so this module cannot import it).
export interface LeadStart {
  userId: number;
  agentId: number;
  projectId: number | null;
  card: { id: number; title: string };
  on: LeadWait;
}

let starter: (input: LeadStart) => Promise<string> = async () =>
  Promise.reject(new Error('No lead starter is set'));

export const setLeadStarter = (start: (input: LeadStart) => Promise<string>): void => {
  starter = start;
};

// What a wait on the caller's leader files: the card, as the hub writes it for the leader to answer.
export interface Filing {
  on: PlanWait;
  title: string;
  // the card's notes, for the leader who will answer it
  notes: (by: 'lead' | 'patrick') => string;
  // the card's blocked reason, written by the hub from the stored answer: what the leader confirms
  reason: string;
  plan: BoardPlan | null;
}

/*
 * Starts a session for the lead once the write that blocked the card on it has committed, opened with
 * a message naming the card and what it waits on, and has it watch the card so the card's later moves
 * wake it. Answers the session, or null when the start failed (logged): the card then waits for the
 * lead's next run. A failed watch is logged and leaves the session started.
 */
export const startLeadFor = async (start: LeadStart): Promise<string | null> => {
  const { userId, agentId: lead, card } = start;
  try {
    const sessionId = await starter(start);
    await watchAs(userId, lead, sessionId, { kind: 'task', id: card.id }).catch(
      (error: unknown) => {
        console.error(
          `Session ${sessionId} of lead ${lead} could not watch card ${card.id}`,
          error,
        );
      },
    );
    return sessionId;
  } catch (error) {
    console.error(`Starting a session of lead ${lead} for card ${card.id} failed`, error);
    return null;
  }
};

// A planning session's card: starts the lead's session (startLeadFor). When the start fails the card
// still waits for the lead's next run: the outcome the caller is told and the stored answer both say
// none instead.
export const startLead = async (
  ctx: SessionWrite,
  filing: Filing,
  started: { lead: number; projectId: number | null; card: { id: number; title: string } },
  outcome: Extract<PlanOutcome, { kind: 'awaiting' }>,
): Promise<void> => {
  const { caller } = ctx;
  const { card } = started;
  const sessionId = await startLeadFor({
    userId: caller.userId,
    agentId: started.lead,
    projectId: started.projectId,
    card,
    on: { kind: 'plan', planSessionId: ctx.session.id, waitsOn: WAITS_ON[filing.on] },
  });
  if (sessionId !== null) return;
  outcome.wake = 'none';
  try {
    await sequelize.query(
      `UPDATE "planAnswers" SET "answer" = jsonb_set("answer", '{wake}', '"none"')
       WHERE "planSessionId" = :planSessionId AND "userId" = :userId AND "questionKey" = :key
         AND ("answer"->>'taskId')::int = :taskId`,
      {
        replacements: {
          planSessionId: ctx.session.id,
          userId: caller.userId,
          key: WAIT_KEYS[filing.on],
          taskId: card.id,
        },
      },
    );
  } catch (rewriteError) {
    console.error(
      `Storing that no session was started for card ${card.id} failed; the stored answer still says started`,
      rewriteError,
    );
  }
};
