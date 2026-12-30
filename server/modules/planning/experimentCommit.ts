import * as v from 'valibot';
import {
  ApprovalsAnswerSchema,
  CellsAnswerSchema,
  costProblem,
  LearnAnswerSchema,
  MeasurementAnswerSchema,
  pastRoundCap,
  RoundCardsAnswerSchema,
  roundOrder,
  RoundStopAnswerSchema,
} from '../../../shared/planning/experiment';
import type { RoundCard, StoredDecisionRule } from '../../../shared/planning/experiment';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanParagraphs } from '../../../shared/validation/Board';
import type { ExperimentRecord } from '../../../shared/validation/PlanStyles';
import type { Transaction } from 'sequelize';
import type BoardPlan from '../../database/models/BoardPlan';
import type PlanSession from '../../database/models/PlanSession';
import { insertPlan, writePlan } from '../board/plans';
import { approveAtReview } from '../board/planApproval';
import { projectTip } from '../board/execution';
import type { FinishContext } from './finish';
import { linkChild, lockedRecord } from './lineage';
import { lineRounds, parentFacts, parentLineOf } from './parent';
import type { ParentLine } from './parent';
import { createCard } from './rapid';
import { bulleted, lines } from './paragraphs';
import type { CardInput } from './rapid';
import { clipped } from '../clipText';
import { CARD_STEPS } from './steps';
import { PlanningError } from './errors';

/*
 * The experiment sequence's commit (shared/planning/experiment.ts), inside the session's write, once
 * E1 to E7 stand and the owner approved the whole round at E8 (experimentDraft writes what they
 * review). First it checks again what may have moved since the answers were given, and
 * reopens the answer that no longer fits instead of writing: the parent line still exists, the
 * round's cost with what the parent and its other children have committed by now stays under the
 * parent's cap (E4), and the round's number is still the line's next (another round committed
 * meanwhile reopens E4, which numbers it again). Then it writes the child plan: in the parent's
 * project, level operational, style experiment, its parent the strategic plan, queued; the parent's
 * intent carried word for word, the paragraphs rendered from the answers, and the style record (every
 * answer, the round, its cap, its cost, the time the decision rule was written, and the cards). The
 * cards, assigned as rapid's are (planning/rapid.ts createCard): one per E5 approval, queued at
 * once, its gate's proof as its exit test; then E6's in order, the setup card first, each cell card
 * waiting on the setup card and its approvals, the readout on every cell, the decision on the
 * readout, each with its done criteria as its exit test, and the decision card's with the decision
 * rule and its four outcomes. The child is added to the parent's line (lineage.ts). Last it writes
 * the round approved (board/planApproval.ts approveAtReview): an approved parent approves no round,
 * and the owner's approval of this one is E8, which came before the commit; no card asks again.
 */

const MEASURE_MAX = 300;

interface Made {
  approvals: Map<string, number>;
  cards: Map<string, number>;
  unassigned: Array<number>;
}

const decisionText = (rule: StoredDecisionRule): string =>
  lines([
    `Decision rule, written before the test (round ${rule.round}, round cap ${rule.lineCap}):`,
    `- promote when ${rule.promote}`,
    `- iterate when ${rule.iterate} (a new round: plan_start on the same parent plan and line)`,
    `- stop when ${rule.stop}`,
    '- revise-parent when the test proved an answer of the parent plan wrong (plan_revise_parent on this card)',
  ]);

const roleNotes = (card: RoundCard, answered: Answered): string => {
  if (card.role === 'setup') {
    const measurement = v.parse(MeasurementAnswerSchema, answered['E3']);
    return lines([
      `**Measurement**: ${measurement.readHow}`,
      `**Baseline**: ${measurement.baseline.value === undefined ? 'set by this round' : String(measurement.baseline.value)}`,
      `**Tracking**:\n${bulleted(
        measurement.tracking.map(
          (entry) => `${entry.what}: ${entry.inPlace ? 'in place' : 'to set up'}`,
        ),
        'none',
      )}`,
      'Every cell card of the round waits on this card.',
    ]);
  }
  if (card.role === 'cell') {
    const cells = v.parse(CellsAnswerSchema, answered['E2']);
    const cell = cells.cells.find((entry) => entry.key === card.cell);
    return lines([
      `**Cell ${card.cell ?? ''}**: segment ${cell?.segment ?? '?'}, message ${cell?.copyId ?? '?'} (by copy id: the published words live there), channel ${cell?.channel ?? '?'}`,
      `**Window**: ${cells.windowDays} days, fixed before it starts`,
      `**Sample**: ${cells.sample.min === undefined ? 'directional only' : `at least ${cells.sample.min}`}`,
    ]);
  }
  if (card.role === 'readout') return 'Reads every cell against the measurement and its baseline.';
  return decisionText(answered['E4'] as StoredDecisionRule);
};

const approvalInput = (
  plan: BoardPlan,
  approval: v.InferOutput<typeof ApprovalsAnswerSchema>['approvals'][number],
  gate: { approver: string; leadTimeDays: number; proof: string } | undefined,
): CardInput => ({
  title: `Approval: ${approval.scope} for cells ${approval.cells.join(', ')}`,
  notes: lines([
    `Approval ${approval.key} of plan #${plan.id} "${plan.title}": the parent's ${approval.scope} gate, from ${gate?.approver ?? 'its approver'}, with a lead time of ${gate?.leadTimeDays ?? '?'} days. The cells it covers wait on this card.`,
  ]),
  owner: approval.owner,
  exitTest: gate?.proof ?? 'The approval is recorded',
  steps: CARD_STEPS,
  dependsOn: [],
  links: [],
  verifyLenses: [],
  verifyNoneReason: 'An approval from outside the hub; its approver decides, nothing is built',
});

const createRound = async (
  ctx: FinishContext,
  plan: BoardPlan,
  answered: Answered,
  parent: ParentLine,
): Promise<Made> => {
  const { caller } = ctx;
  const made: Made = { approvals: new Map(), cards: new Map(), unassigned: [] };
  const baseCommit = await projectTip(caller.userId, plan.projectId);
  const { approvals } = v.parse(ApprovalsAnswerSchema, answered['E5']);
  const facts = await parentFacts(caller.userId, parent, { transaction: ctx.write.transaction });
  for (const approval of approvals) {
    const gate = facts.gates.find((entry) => entry.scope === approval.scope);
    const task = await createCard(ctx, plan, approvalInput(plan, approval, gate), baseCommit);
    made.approvals.set(approval.key, task.id);
    if (approval.owner === caller.agentId) made.unassigned.push(task.id);
  }
  const { cards } = v.parse(RoundCardsAnswerSchema, answered['E6']);
  const rule = answered['E4'] as StoredDecisionRule;
  for (const card of roundOrder(cards)) {
    const dependsOn = card.dependsOn.map((key) => {
      const id = made.cards.get(key) ?? made.approvals.get(key);
      if (id === undefined) {
        throw new Error(`Card ${card.key} waits on ${key}, which the commit did not make`);
      }
      return id;
    });
    const task = await createCard(
      ctx,
      plan,
      {
        title: card.title,
        notes: lines([
          `The ${card.role} card ${card.key} of round ${rule.round} of plan #${plan.id} "${plan.title}".`,
          '',
          roleNotes(card, answered),
          dependsOn.length === 0
            ? null
            : `**Waits on**: ${card.dependsOn.join(', ')}. The hub queues this card once every card it waits on reaches the dependency gate.`,
        ]),
        owner: card.owner,
        exitTest:
          card.role === 'decision'
            ? [...card.done, decisionText(rule)].join('\n')
            : card.done.join('\n'),
        steps: CARD_STEPS,
        dependsOn,
        links: [],
        verifyLenses: [],
        verifyNoneReason: 'A round card of an experiment plan; its leader checks it',
      },
      baseCommit,
    );
    made.cards.set(card.key, task.id);
    if (card.owner === caller.agentId) made.unassigned.push(task.id);
  }
  return made;
};

const paragraphsOf = (
  answered: Answered,
  parent: ParentLine,
  rule: StoredDecisionRule,
): PlanParagraphs => {
  const learn = v.parse(LearnAnswerSchema, answered['E1']);
  const cells = v.parse(CellsAnswerSchema, answered['E2']);
  const measurement = v.parse(MeasurementAnswerSchema, answered['E3']);
  const stop = v.parse(RoundStopAnswerSchema, answered['E7']);
  const { approvals } = v.parse(ApprovalsAnswerSchema, answered['E5']);
  const { cards } = v.parse(RoundCardsAnswerSchema, answered['E6']);
  return {
    situation: lines([
      `**Parent**: plan #${parent.plan.id} "${parent.plan.title}", line ${parent.line.key}: ${parent.line.goal}`,
      `**Entry condition**: ${parent.line.entry}`,
      `**Why it holds now**: ${learn.entryHolds}`,
    ]),
    mission: lines([
      `**This round learns**: ${learn.learns}`,
      '',
      `**Carried intent** (plan #${parent.plan.id} and its parent, word for word):`,
      ...learn.carriedIntent.map((intent) => `> ${intent}`),
    ]),
    intent: parent.plan.paragraphs?.intent ?? '',
    execution: [
      `**Cells** (${cells.windowDays} days, ${cells.sample.min === undefined ? 'directional only' : `at least ${cells.sample.min} a cell`}):\n${bulleted(
        cells.cells.map(
          (cell) => `${cell.key}: ${cell.segment}, message ${cell.copyId}, channel ${cell.channel}`,
        ),
        'none',
      )}`,
      `**Measurement**: ${measurement.readHow}`,
      `**Approvals**:\n${bulleted(
        approvals.map(
          (approval) => `${approval.key}: ${approval.scope} for cells ${approval.cells.join(', ')}`,
        ),
        'none',
      )}`,
      `**Cards**:\n${bulleted(
        cards.map(
          (card) =>
            `${card.key} (${card.role}${card.cell === undefined ? '' : ` ${card.cell}`}): ${card.title}${card.dependsOn.length === 0 ? '' : `, after ${card.dependsOn.join(', ')}`}`,
        ),
        'none',
      )}`,
    ].join('\n\n'),
    support: `**Cost of this round**: ${rule.cost.amount} ${rule.cost.currency}, counted against plan #${parent.plan.id}'s spend cap`,
    commandSignal: [
      decisionText(rule),
      `**Stop rule**: stop when ${stop.when}, and loop back to the parent's ${stop.loopsTo}`,
    ].join('\n\n'),
  };
};

// The round as the commit would write it, for the owner's review of the whole draft (E8).
export const experimentDraft = async (
  userId: number,
  session: Pick<PlanSession, 'parentPlanId' | 'lineKey'>,
  answered: Answered,
  transaction: Transaction,
): Promise<{ name: string; sections: string; draft: string }> => {
  const parent =
    session.parentPlanId === null
      ? { missing: 'The parent plan is gone' }
      : await parentLineOf(userId, session.parentPlanId, session.lineKey ?? '', transaction);
  if ('missing' in parent) {
    throw new PlanningError(`The round cannot be drafted: ${parent.missing}`);
  }
  const rule = answered['E4'] as StoredDecisionRule;
  const paragraphs = paragraphsOf(answered, parent, rule);
  return {
    name: `round ${rule.round} of line ${parent.line.key} of plan #${parent.plan.id}`,
    sections:
      'Situation: E1; Mission: E1; Execution: E2, E3, E5, E6; Support: E4; Command and signal: E4, E7.',
    draft: [
      `## Intent\n\n${paragraphs.intent ?? ''}`,
      `## Situation\n\n${paragraphs.situation ?? ''}`,
      `## Mission\n\n${paragraphs.mission ?? ''}`,
      `## Execution\n\n${paragraphs.execution ?? ''}`,
      `## Support\n\n${paragraphs.support ?? ''}`,
      `## Command and signal\n\n${paragraphs.commandSignal ?? ''}`,
    ].join('\n\n'),
  };
};

export const finishExperiment = async (ctx: FinishContext): Promise<void> => {
  const { write, caller, session } = ctx;
  const answered = Object.fromEntries(
    ctx.rows.filter((row) => row.status === 'answered').map((row) => [row.questionKey, row.answer]),
  );
  const refuse = async (key: string, why: string): Promise<void> => {
    await ctx.reopen(key, `The commit was refused: ${why}`);
    ctx.outcomes.push({ kind: 'commitRefused', key, why });
  };
  const parent =
    session.parentPlanId === null
      ? { missing: 'The parent plan is gone' }
      : await parentLineOf(
          caller.userId,
          session.parentPlanId,
          session.lineKey ?? '',
          write.transaction,
        );
  if ('missing' in parent) {
    await refuse('E1', parent.missing);
    return;
  }
  const rule = answered['E4'] as StoredDecisionRule;
  // the parent's row is locked first, so two rounds of its lines commit one at a time and each
  // counts the other's cost and round
  await lockedRecord(ctx, parent.plan.id);
  const facts = await parentFacts(caller.userId, parent, { transaction: write.transaction });
  const costWhy = costProblem(rule, facts);
  if (costWhy !== null) {
    await refuse('E4', costWhy);
    return;
  }
  const rounds = await lineRounds(caller.userId, parent, write.transaction);
  if (rounds.length + 1 !== rule.round) {
    await refuse(
      'E4',
      `Line ${parent.line.key} has had ${rounds.length} rounds since this one was numbered ${rule.round}: answer the decision rule again to number it`,
    );
    return;
  }
  if (pastRoundCap(rule.round, rule.lineCap) && rule.approved !== true) {
    await refuse(
      'E4',
      `Round ${rule.round} is past the line's round cap of ${rule.lineCap} and the owner has not approved it`,
    );
    return;
  }
  const learn = v.parse(LearnAnswerSchema, answered['E1']);
  const paragraphs = paragraphsOf(answered, parent, rule);
  const record = (made: Made, decisionRuleAt: string): ExperimentRecord => {
    const { cards } = v.parse(RoundCardsAnswerSchema, answered['E6']);
    const idOf = (role: RoundCard['role']): number =>
      made.cards.get(cards.find((card) => card.role === role)?.key ?? '') ?? 0;
    return {
      answers: Object.fromEntries(
        ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'].map((key) => [key, answered[key]]),
      ),
      parentPlanId: parent.plan.id,
      lineKey: parent.line.key,
      round: rule.round,
      roundCap: rule.lineCap,
      cost: rule.cost,
      decisionRuleAt,
      cards: {
        setup: idOf('setup'),
        cells: Object.fromEntries(
          cards
            .filter((card) => card.role === 'cell')
            .map((card) => [card.cell ?? '', made.cards.get(card.key) ?? 0]),
        ),
        approvals: Object.fromEntries(made.approvals),
        readout: idOf('readout'),
        decision: idOf('decision'),
      },
    };
  };
  // the decision rule is written now, before any card of the round exists
  const decisionRuleAt = new Date().toISOString();
  const plan = await insertPlan(write.transaction, caller.userId, {
    title: clipped(`Round ${rule.round} of line ${parent.line.key}: ${learn.learns}`),
    projectId: parent.plan.projectId,
    status: 'queued',
    level: 'operational',
    style: 'experiment',
    parentPlanId: parent.plan.id,
    paragraphs,
    measures: [
      {
        kind: 'effectiveness',
        text: clipped(`The readout answers: ${learn.learns}`, MEASURE_MAX),
      },
      {
        kind: 'performance',
        text: clipped('Every cell ran its full window after its setup and approvals', MEASURE_MAX),
      },
    ],
  });
  const made = await createRound(ctx, plan, answered, parent);
  const { plan: written } = await writePlan(write.transaction, caller.userId, plan.id, {
    fields: { style: 'experiment', styleFields: record(made, decisionRuleAt) },
  });
  ctx.plans.push(written);
  const linked = await linkChild(ctx, parent.plan.id, parent.line.key, plan.id);
  if (linked !== null) ctx.plans.push(linked);
  await approveAtReview(write, written);
  await ctx.bump({ status: 'committed', planId: plan.id });
  ctx.outcomes.push({
    kind: 'committed',
    planId: plan.id,
    taskIds: [...made.approvals.values(), ...made.cards.values()],
    unassigned: made.unassigned,
  });
};
