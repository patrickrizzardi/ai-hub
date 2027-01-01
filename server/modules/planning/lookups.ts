import { Op, QueryTypes } from 'sequelize';
import { isBankKey, PROBE_KEYS } from '../../../shared/planning/brainstorm';
import { isFinished } from '../../../shared/planning/engine';
import type { AnswerStates } from '../../../shared/planning/engine';
import type { PlanWait } from '../../../shared/validation/PlanSession';
import { sequelize } from '../../database/models';
import PlanAnswer from '../../database/models/PlanAnswer';
import { publishPlan, writePlan } from '../board/plans';
import { inBoardTransaction } from '../board/write';
import { onTurnEnd } from '../sessions/turns';

/*
 * What the planning module reads and links outside a session's own writes (sessions.ts): the answer
 * states of a session's rows, the waits an answer can be on, the sessions holding their commit on a
 * plan (read by sessions/boardWake.ts), and the plan-to-message link filled when a turn ends.
 */

export const statesOf = (rows: ReadonlyArray<PlanAnswer>): AnswerStates =>
  Object.fromEntries(
    rows.map((row) => [row.questionKey, { status: row.status, answer: row.answer }]),
  );

// The answers that can wait on the owner's card, and what each waits for; the brainstorm's probes
// and bank questions wait as probe and bank.
const WAITS: Readonly<Record<string, PlanWait>> = {
  R3: 'intent',
  R5: 'risk',
  S1: 'mission',
  S2: 'cap',
  E4: 'round',
  O4: 'readBack',
  O7: 'spikes',
  O8: 'approach',
  O14: 'draft',
  S8: 'draft',
  E8: 'draft',
};

export const waitOn = (key: string): PlanWait | null => {
  if (PROBE_KEYS.includes(key)) return 'probe';
  if (isBankKey(key)) return 'bank';
  return WAITS[key] ?? null;
};

// What each wait is for, as the replies name it.
export const WAIT_NAMES: Record<PlanWait, string> = {
  intent: 'proposed intent',
  risk: 'hard-to-undo items',
  mission: 'proposed mission',
  cap: 'proposed spend cap',
  round: 'round past its cap',
  probe: 'brainstorm question',
  bank: 'question from the bank',
  readBack: 'intent read-back',
  spikes: 'unknowns and spikes',
  approach: 'approach pick',
  draft: 'whole draft',
};

/*
 * The planning sessions whose rapid commit is held on the plan (rapid.ts finishFirst), with the run
 * each belongs to: open, every question answered, and O1 calling the plan finishFirst. A hold is
 * nothing more than that, so a session that commits or is abandoned is no longer one, and no record
 * outlives it. sessions/boardWake.ts wakes these runs when the owner finishes the plan.
 */
export const heldPlanners = async (
  userId: number,
  planId: number,
): Promise<Array<{ sessionId: string; planSessionId: number }>> => {
  const candidates = await sequelize.query<{ id: number; sessionId: string }>(
    `SELECT s."id", s."sessionId" FROM "planSessions" s
       JOIN "planAnswers" a ON a."planSessionId" = s."id" AND a."userId" = s."userId"
      WHERE s."userId" = :userId AND s."sequence" = 'rapid' AND s."status" = 'open'
        AND s."sessionId" IS NOT NULL AND a."questionKey" = 'O1' AND a."status" = 'answered'
        AND a."answer" @> CAST(:held AS jsonb)
      ORDER BY s."id"`,
    {
      replacements: {
        userId,
        held: JSON.stringify({ calls: [{ planId, call: 'finishFirst' }] }),
      },
      type: QueryTypes.SELECT,
    },
  );
  if (candidates.length === 0) return [];
  const rows = await PlanAnswer.findAll({
    where: { userId, planSessionId: { [Op.in]: candidates.map(({ id }) => id) } },
  });
  return candidates.flatMap((session) =>
    isFinished(
      'rapid',
      statesOf(rows.filter((row) => Number(row.planSessionId) === Number(session.id))),
    )
      ? [{ sessionId: session.sessionId, planSessionId: Number(session.id) }]
      : [],
  );
};

/*
 * Fills the link from a plan to the message its intent was quoted from, once the CLI has stored
 * that message. An R3 quote found in the message the running turn started with has no stored row to
 * point at while the turn runs (quotes.ts), so the plan was written quoted with no link, and the
 * answer kept the message's uuid. The CLI stores the message as the turn ends, so this runs when
 * the session's turn has ended; a plan whose message is still not stored is tried again at that
 * session's next turn end.
 */
export const linkIntentMessages = async (userId: number, sessionId: string): Promise<void> => {
  const links = await sequelize.query<{ planId: number; messageId: number }>(
    `SELECT ps."planId", m."id" AS "messageId"
       FROM "sessionMessages" m
       JOIN "planAnswers" a ON a."questionKey" = 'R3' AND a."status" = 'answered'
        AND a."answer"->>'messageUuid' = m."uuid"
       JOIN "planSessions" ps ON ps."id" = a."planSessionId" AND ps."userId" = a."userId"
       JOIN "boardPlans" p ON p."id" = ps."planId" AND p."userId" = ps."userId"
      WHERE m."sessionId" = :sessionId AND m."subpath" = '' AND m."type" = 'user'
        AND ps."userId" = :userId AND p."intentSource" = 'quoted' AND p."intentMessageId" IS NULL`,
    { replacements: { userId, sessionId }, type: QueryTypes.SELECT },
  );
  for (const { planId, messageId } of links) {
    const plan = await inBoardTransaction(userId, async (write) => {
      const { plan: written } = await writePlan(write.transaction, userId, planId, {
        fields: { intentMessageId: messageId },
      });
      return written;
    });
    await publishPlan(userId, plan);
  }
};

onTurnEnd(({ sessionId, userId }) => {
  linkIntentMessages(userId, sessionId).catch((error: unknown) => {
    console.error(`Linking the plan intents quoted in session ${sessionId} failed`, error);
  });
});
