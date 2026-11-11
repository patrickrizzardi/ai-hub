import * as v from 'valibot';
import { StoredHardToUndoSchema } from '../../../shared/planning/answers';
import type { StoredHardToUndo, StoredIntent } from '../../../shared/planning/answers';
import { isBrainstormKey, storedProbe } from '../../../shared/planning/brainstorm';
import { ApproachAnswerSchema, ownerNotesOf } from '../../../shared/planning/checkpoint';
import { pastRoundCap } from '../../../shared/planning/experiment';
import type { StoredDecisionRule } from '../../../shared/planning/experiment';
import {
  MissionAnswerSchema,
  OverlapAnswerSchema,
  SpikesAnswerSchema,
} from '../../../shared/planning/rapid';
import { capText, cents, StoredConstraintsSchema } from '../../../shared/planning/strategic';
import type { StoredConstraints } from '../../../shared/planning/strategic';
import { approachAsk, draftAsk, probeAsk, readBackAsk, spikesAsk } from './checkpoints';
import { experimentDraft } from './experimentCommit';
import { answeredIn } from './finish';
import type { SessionWrite } from './finish';
import { askOwner } from './owner';
import type { OwnerAsk } from './owner';
import { rapidDraft, recordOverlap } from './rapid';
import { strategicDraft } from './strategicCommit';

/*
 * What an answer records beyond its own row, inside the session's write (sessions.ts answerQuestion):
 * every question that goes to the owner files its card through the one seam (owner.ts askOwner),
 * which also asks in the owner's chat first, and the session waits; O1 writes the plan row (rapid.ts recordOverlap). The cards: R3's and S1's
 * proposals, S2's proposed spend cap, an E4 round past its line's cap, R5's hard-to-undo items, a
 * brainstorm probe or bank question sent as a proposal, an ask or an opinion, and the checkpoints
 * (checkpoints.ts writes those cards): O4's read-back, O7's unknowns and spikes, O8's approaches,
 * and the whole draft (O14, S8, E8). A checkpoint answered again keeps the owner's earlier notes.
 */

// Asks the owner through the seam (owner.ts) for the session's own answer to `key`.
const fileApproval = async (ctx: SessionWrite, key: string, card: OwnerAsk): Promise<number> =>
  askOwner(ctx, key, card);

// What an R3 proposal files: the approval card, blocked on the owner, and the session waiting.
const fileIntent = async (ctx: SessionWrite, proposal: string): Promise<StoredIntent> => {
  const taskId = await fileApproval(ctx, 'R3', {
    on: 'intent',
    approve: 'Approve the intent',
    title: `Approve intent: ${proposal}`,
    notes: [
      `Planning session ${ctx.session.id} proposes an intent for its plan and waits on your answer. The proposal is this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored proposal, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write the intent again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed intent: ${proposal}`,
    detail: `The planner proposes this intent for the plan: ${proposal}`,
  });
  return { proposal, taskId };
};

// What an S1 proposal files: the approval card for the goal's mission, and the session waiting.
const fileMission = async (ctx: SessionWrite, proposal: string): Promise<StoredIntent> => {
  const taskId = await fileApproval(ctx, 'S1', {
    on: 'mission',
    approve: 'Approve the mission',
    title: `Approve mission: ${proposal}`,
    notes: [
      `Planning session ${ctx.session.id} proposes the mission of a strategic plan and waits on your answer. The proposal is this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored proposal, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write it again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed mission: ${proposal}`,
    detail: `The planner proposes this mission for the strategic plan: ${proposal}`,
  });
  return { proposal, taskId };
};

// What an S2 proposal files: the approval card for the plan's spend cap, and the session waiting.
const fileCap = async (
  ctx: SessionWrite,
  answer: StoredConstraints,
): Promise<{ taskId: number }> => {
  const cap = answer.spendCap;
  const taskId = await fileApproval(ctx, 'S2', {
    on: 'cap',
    approve: 'Approve the spend cap',
    title: `Approve spend cap: ${capText(cap)}`,
    notes: [
      `Planning session ${ctx.session.id} proposes the spend cap of a strategic plan: the most the plan and its child plans may commit. It waits on your answer. The cap and the planner's reasoning are this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored cap, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's spend cap. Reject it with a note (the cap you want, or no paid spend) to send the agent back to answer again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed spend cap: ${capText(cap)}${cents(cap.committed) > 0 ? `, ${cap.committed} committed already` : ''}. The planner's reasoning: ${cap.proposal ?? ''}`,
    detail: `The planner proposes this spend cap: ${capText(cap)}${cents(cap.committed) > 0 ? `, ${cap.committed} committed already` : ''}. Its reasoning: ${cap.proposal ?? ''}`,
  });
  return { taskId };
};

// What an E4 round past its line's round cap files: one approval card, and the session waiting.
const fileRound = async (
  ctx: SessionWrite,
  rule: StoredDecisionRule,
): Promise<StoredDecisionRule> => {
  const taskId = await fileApproval(ctx, 'E4', {
    on: 'round',
    approve: 'Approve the round',
    title: `Approve round ${rule.round} of line ${ctx.session.lineKey ?? ''}, past its cap of ${rule.lineCap}`,
    notes: [
      `Planning session ${ctx.session.id} plans round ${rule.round} of line ${ctx.session.lineKey ?? ''} of plan #${ctx.session.parentPlanId ?? '?'}, past the line's round cap of ${rule.lineCap}, and waits on your answer. The round and its cost are this card's blocked reason, written by the hub from the stored answer.`,
      '',
      'Approve to let the round go on. Reject with a note to send the agent back to its decision rule; the note reaches the agent.',
    ].join('\n'),
    reason: `Approve or reject round ${rule.round} of line ${ctx.session.lineKey ?? ''}, past its round cap of ${rule.lineCap}, costing ${rule.cost.amount} ${rule.cost.currency}`,
    detail: `Round ${rule.round} of line ${ctx.session.lineKey ?? ''} is past the line's round cap of ${rule.lineCap} and costs ${rule.cost.amount} ${rule.cost.currency}.`,
  });
  return { ...rule, taskId };
};

// What an R5 list of items files: one approval card naming each item, and the session waiting. The
// owner approves the risk once, here; the cards that carry the items out need no approval of their
// own.
const fileRisk = async (ctx: SessionWrite, answer: StoredHardToUndo): Promise<StoredHardToUndo> => {
  const items = (answer.items ?? []).map(
    (item, index) => `${index + 1}. ${item.what} (${item.kind})`,
  );
  const taskId = await fileApproval(ctx, 'R5', {
    on: 'risk',
    approve: 'Approve the items',
    title: `Approve hard-to-undo items: ${items.length === 1 ? '1 item' : `${items.length} items`}`,
    notes: [
      `Planning session ${ctx.session.id} found work that is hard to undo and waits on your answer. The items are this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is those stored items, whatever the title and these notes say.`,
      '',
      'Approve to let the plan go on and carry them out. Reject with a note to send the agent back to answer the question again; the note reaches the agent.',
    ].join('\n'),
    reason: `Approve or reject these hard-to-undo items:\n\n${items.join('\n')}`,
    detail: `The hard-to-undo items:\n\n${items.join('\n')}`,
  });
  return { ...answer, taskId };
};

// The draft of the session's plan as the owner reviews it before the commit.
const draftOf = async (
  ctx: SessionWrite,
): Promise<{ name: string; sections: string; draft: string }> => {
  const answered = answeredIn(ctx.rows);
  const { session } = ctx;
  if (session.sequence === 'strategic') return strategicDraft(answered);
  if (session.sequence === 'experiment') {
    return experimentDraft(ctx.caller.userId, session, answered, ctx.write.transaction);
  }
  return rapidDraft(answered, session.planId);
};

// What a brainstorm answer or a checkpoint asks the owner, when it asks anything (checkpoints.ts).
const recordAsked = async (ctx: SessionWrite, key: string, checked: unknown): Promise<unknown> => {
  const { session } = ctx;
  if (isBrainstormKey(key)) {
    const stored = storedProbe(checked);
    if (stored?.sent === undefined || stored.taskId !== undefined) return checked;
    const taskId = await fileApproval(ctx, key, probeAsk(session.id, key, stored));
    return { ...stored, taskId };
  }
  const ask = async (card: OwnerAsk, answer: object): Promise<unknown> => ({
    ...answer,
    taskId: await fileApproval(ctx, key, card),
  });
  if (key === 'O4') {
    // the owner's earlier read-back answers stay with the reading rewritten against them
    const before = ctx.rows.find((row) => row.questionKey === 'O4')?.answer;
    const kept = ownerNotesOf(before);
    const mission = v.parse(MissionAnswerSchema, checked);
    return ask(readBackAsk(session.id, session.planId, mission), {
      ...mission,
      ...(kept.length === 0 ? {} : { ownerReplies: kept }),
    });
  }
  if (key === 'O7') {
    const before = ctx.rows.find((row) => row.questionKey === 'O7')?.answer;
    const kept = ownerNotesOf(before);
    const spikes = v.parse(SpikesAnswerSchema, checked);
    return ask(spikesAsk(session.id, session.planId, answeredIn(ctx.rows), spikes), {
      ...spikes,
      ...(kept.length === 0 ? {} : { ownerReplies: kept }),
    });
  }
  if (key === 'O8') {
    const before = ctx.rows.find((row) => row.questionKey === 'O8')?.answer;
    const kept = ownerNotesOf(before);
    const approach = v.parse(ApproachAnswerSchema, checked);
    return ask(approachAsk(session.id, session.planId, approach), {
      ...approach,
      ...(kept.length === 0 ? {} : { ownerReplies: kept }),
    });
  }
  if (key === 'O14' || key === 'S8' || key === 'E8') {
    return ask(draftAsk(session.id, await draftOf(ctx)), { ready: true });
  }
  return checked;
};

// What an answer of `key` records beyond its row: R3's, S1's and S2's proposals file their approval
// cards, an E4 round past its cap and R5's items file theirs, a brainstorm answer sent to the owner
// and every checkpoint file theirs (recordAsked), and O1 writes the plan row (rapid.ts
// recordOverlap).
export const recordAnswer = async (
  ctx: SessionWrite,
  key: string,
  checked: unknown,
): Promise<unknown> => {
  if (isBrainstormKey(key) || ['O4', 'O7', 'O8', 'O14', 'S8', 'E8'].includes(key)) {
    return recordAsked(ctx, key, checked);
  }
  const intent = v.safeParse(v.object({ proposal: v.string() }), checked);
  if (key === 'R3' && intent.success) return fileIntent(ctx, intent.output.proposal);
  if (key === 'S1' && intent.success) {
    return { ...(checked as object), ...(await fileMission(ctx, intent.output.proposal)) };
  }
  if (key === 'S2') {
    const constraints = v.parse(StoredConstraintsSchema, checked);
    if (constraints.spendCap.proposal !== undefined) {
      return { ...(checked as object), ...(await fileCap(ctx, constraints)) };
    }
  }
  if (key === 'E4') {
    const rule = checked as StoredDecisionRule;
    if (pastRoundCap(rule.round, rule.lineCap)) return fileRound(ctx, rule);
  }
  const risk = v.safeParse(StoredHardToUndoSchema, checked);
  if (key === 'R5' && risk.success && (risk.output.items?.length ?? 0) > 0) {
    return fileRisk(ctx, risk.output);
  }
  if (key === 'O1') {
    return recordOverlap(ctx, answeredIn(ctx.rows), v.parse(OverlapAnswerSchema, checked));
  }
  return checked;
};
