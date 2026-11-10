import * as v from 'valibot';
import type { StoredIntent } from '../../../shared/planning/answers';
import { brainstormText } from '../../../shared/planning/brainstorm';
import {
  capText,
  DriversAnswerSchema,
  EvidenceAnswerSchema,
  StoredGoalSchema,
  LinesAnswerSchema,
  ObjectiveMeasuresAnswerSchema,
  PositioningAnswerSchema,
  StoredConstraintsSchema,
} from '../../../shared/planning/strategic';
import type { PositioningAnswer } from '../../../shared/planning/strategic';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanMeasure, PlanParagraphs } from '../../../shared/validation/Board';
import type { StrategicRecord } from '../../../shared/validation/PlanStyles';
import { insertPlan } from '../board/plans';
import { fileStrategicApproval } from './approvalCard';
import type { FinishContext } from './finish';
import { intentFieldsOf, runProject } from './rapid';
import { bulleted, lines } from './paragraphs';
import { clipped } from './steps';

/*
 * The strategic sequence's commit (shared/planning/strategic.ts), inside the session's write, once
 * S1 to S7 stand. It writes the parent plan row: in the caller's project, level strategic, style strategic,
 * queued, its intent from S1 (quoted with its message, or approved), every OPORD paragraph rendered
 * from the answers (situation from S3 and S4, mission from S1 and S5, intent from S1, execution
 * from S6 and S7, support from S2, command and signal from S2 and S5), the measures of S5, and the
 * style record: every answer by its key, the target, the spend cap the owner gave at S2 (quoted, or
 * approved on its card; this plan's own, which its child rounds are held to), and one record per
 * line of effort,
 * with no child plan yet. It makes no card: each line's child is planned just in time with
 * plan_start naming this plan and the line. The situation opens with the brainstorm, and the
 * mission and support carry the owner's own B3 and B5 words that S5 and S2 cited. strategicDraft
 * writes the same paragraphs for the owner's review of the whole draft (S8), before the commit.
 */

const MEASURE_MAX = 300;

const situationOf = (answered: Answered): string => {
  const evidence = v.parse(EvidenceAnswerSchema, answered['S3']);
  const drivers = v.parse(DriversAnswerSchema, answered['S4']);
  const own = evidence.ownData;
  const brainstorm = brainstormText(answered);
  return [
    ...(brainstorm === null ? [] : [brainstorm]),
    `**Own data**: ${own.status}${own.ref === undefined ? '' : ` (${own.ref.ref}, taken ${own.ref.date}, ${own.ref.confidence} confidence, expires ${own.ref.expires})`}`,
    `**Fact sheet**: ${evidence.factSheet.ref === undefined ? `none: ${evidence.factSheet.none ?? ''}` : `${evidence.factSheet.ref.ref} (${evidence.factSheet.ref.date}, ${evidence.factSheet.ref.confidence} confidence)`}`,
    `**Lessons**:\n${bulleted(
      evidence.lessons.map((mark) => `lesson #${mark.lessonId}: ${mark.mark}`),
      'none shown',
    )}`,
    `**What drives the plan**: ${drivers.drive}`,
    ...(drivers.unknown === undefined ? [] : [`**Biggest unknown**: ${drivers.unknown}`]),
    ...(drivers.constraint === undefined
      ? []
      : [`**Binding constraint**: ${drivers.constraint.area}: ${drivers.constraint.why}`]),
  ].join('\n\n');
};

const missionOf = (answered: Answered): string => {
  const goal = v.parse(StoredGoalSchema, answered['S1']);
  const objective = v.parse(ObjectiveMeasuresAnswerSchema, answered['S5']);
  const owner = objective.effectiveness.flatMap((measure) => measure.owner ?? []);
  return lines([
    `**Goal**: ${goal.target.number} ${goal.target.unit} by ${goal.target.by}`,
    `**Objective of this phase** (${objective.objective.kind}): ${objective.objective.text}`,
    ...(owner.length === 0
      ? []
      : [`**How the owner will know, in their words** (B3):\n${bulleted(owner, '')}`]),
  ]);
};

const proofText = (proof: PositioningAnswer['messages'][number]['proof'][number]): string => {
  if (proof.source === 'lesson') return `lesson #${proof.lessonId ?? '?'}`;
  if (proof.source === 'cited') return `cited, ${proof.cite ?? ''}`;
  return proof.source;
};

const executionOf = (answered: Answered): string => {
  const positioning = v.parse(PositioningAnswerSchema, answered['S6']);
  const { lines: efforts, notYet } = v.parse(LinesAnswerSchema, answered['S7']);
  return [
    `**Positioning**: ${positioning.statement}`,
    `**Messages** (by copy id; committing this plan approves no copy):\n${bulleted(
      positioning.messages.map(
        (message) =>
          `${message.segment}: ${message.copyId}, proof: ${message.proof
            .map(proofText)
            .join('; ')}`,
      ),
      'none',
    )}`,
    `**Lines of effort** (parallel unless a line names the lines it comes after; each child is planned just in time with plan_start naming this plan and the line):\n${bulleted(
      efforts.map((line) =>
        [
          `${line.key}: ${line.goal} (child type ${line.childType}, owner agent #${line.owner}${line.after.length === 0 ? '' : `, after ${line.after.join(', ')}`})`,
          `  entry: ${line.entry}`,
          `  exit: ${line.exit.join('; ')}`,
          `  stops when ${line.stopRule.when}, and loops back to ${line.stopRule.loopsTo}`,
        ].join('\n'),
      ),
      'none',
    )}`,
    `**Not doing yet**:\n${bulleted(notYet, 'nothing named')}`,
  ].join('\n\n');
};

const supportOf = (answered: Answered): string => {
  const constraints = v.parse(StoredConstraintsSchema, answered['S2']);
  const cap = constraints.spendCap;
  const source = cap.quote === undefined ? 'approved by the owner' : `the owner: "${cap.quote}"`;
  return [
    `**Spend cap** (${source}): ${capText(cap)}; ${cap.committed} committed before this plan`,
    `**Channels**: ${constraints.channels.join(', ')}`,
    `**Approval gates**:\n${bulleted(
      constraints.approvalGates.map(
        (gate) =>
          `${gate.scope}: ${gate.approver}, ${gate.leadTimeDays} days, proof: ${gate.proof}`,
      ),
      'none',
    )}`,
    `**Other limits**:\n${bulleted(
      constraints.other.map((entry) => `${entry.kind}: ${entry.text}`),
      'none',
    )}`,
    ...((constraints.ownerConstraints ?? []).length === 0
      ? []
      : [
          `**Constraints, in the owner's words** (B5):\n${bulleted(constraints.ownerConstraints ?? [], '')}`,
        ]),
  ].join('\n\n');
};

const commandSignalOf = (answered: Answered): string => {
  const constraints = v.parse(StoredConstraintsSchema, answered['S2']);
  const objective = v.parse(ObjectiveMeasuresAnswerSchema, answered['S5']);
  const { reviewBy } = v.parse(LinesAnswerSchema, answered['S7']);
  return [
    `**Pause authority**: ${constraints.pauseAuthority.who}, within ${constraints.pauseAuthority.within}`,
    `**Moving money between channels**: ${constraints.reallocation === 'owner' ? 'the owner decides' : 'allowed within the cap'}`,
    `**Guardrails**:\n${bulleted(
      objective.guardrails.map((guardrail) => `${guardrail.text}: ${guardrail.limit}`),
      'none',
    )}`,
    `**Review by**: ${reviewBy}`,
  ].join('\n\n');
};

const measuresOf = (answered: Answered): Array<PlanMeasure> => {
  const { effectiveness, performance } = v.parse(ObjectiveMeasuresAnswerSchema, answered['S5']);
  return [
    ...effectiveness.map((measure) => {
      const baseline =
        measure.baseline.value === undefined ? 'set by round 1' : String(measure.baseline.value);
      const target =
        measure.target.value === undefined
          ? `${measure.target.min ?? ''} to ${measure.target.max ?? ''}`
          : String(measure.target.value);
      return {
        kind: 'effectiveness' as const,
        text: clipped(
          `${measure.text}: from ${baseline} to ${target} by ${measure.by} (${measure.source})`,
          MEASURE_MAX,
        ),
      };
    }),
    ...performance.map((measure) => ({
      kind: 'performance' as const,
      text: clipped(`${measure.text} (${measure.source})`, MEASURE_MAX),
    })),
  ];
};

const recordOf = (answered: Answered): StrategicRecord => {
  const goal = v.parse(StoredGoalSchema, answered['S1']);
  const { spendCap } = v.parse(StoredConstraintsSchema, answered['S2']);
  const efforts = v.parse(LinesAnswerSchema, answered['S7']);
  return {
    answers: Object.fromEntries(
      ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'].map((key) => [key, answered[key]]),
    ),
    target: goal.target,
    spendCap: {
      amount: spendCap.amount,
      currency: spendCap.currency ?? null,
      period: spendCap.period ?? null,
      committed: spendCap.committed,
    },
    lines: efforts.lines.map((line) => ({
      key: line.key,
      childType: line.childType,
      after: line.after,
      owner: line.owner,
      childPlanIds: [],
    })),
    reviewBy: efforts.reviewBy,
    revision: 1,
    reopened: [],
    revisions: [],
  };
};

// The strategic plan as the commit would write it, for the owner's review of the whole draft (S8).
export const strategicDraft = (
  answered: Answered,
): { name: string; sections: string; draft: string } => {
  const goal = v.parse(StoredGoalSchema, answered['S1']);
  const intent = answered['S1'] as StoredIntent;
  return {
    name: `the strategic plan "Goal: ${goal.target.number} ${goal.target.unit} by ${goal.target.by}"`,
    sections:
      'Situation: the brainstorm (B1 to B6), S3, S4; Mission: S1, S5; Intent: S1; Measures: S5; Execution: S6, S7; Support: S2; Command and signal: S2, S5, S7.',
    draft: [
      `## Intent\n\n${intent.quote ?? intent.proposal ?? ''}`,
      `## Situation\n\n${situationOf(answered)}`,
      `## Mission\n\n${missionOf(answered)}`,
      `## Measures\n\n${bulleted(
        measuresOf(answered).map((measure) => `${measure.kind}: ${measure.text}`),
        'none',
      )}`,
      `## Execution\n\n${executionOf(answered)}`,
      `## Support\n\n${supportOf(answered)}`,
      `## Command and signal\n\n${commandSignalOf(answered)}`,
    ].join('\n\n'),
  };
};

export const finishStrategic = async (ctx: FinishContext): Promise<void> => {
  const { write, caller } = ctx;
  const answered = Object.fromEntries(
    ctx.rows.filter((row) => row.status === 'answered').map((row) => [row.questionKey, row.answer]),
  );
  const goal = v.parse(StoredGoalSchema, answered['S1']);
  const intent = answered['S1'] as StoredIntent;
  const paragraphs: PlanParagraphs = {
    situation: situationOf(answered),
    mission: missionOf(answered),
    intent: intent.quote ?? intent.proposal ?? '',
    execution: executionOf(answered),
    support: supportOf(answered),
    commandSignal: commandSignalOf(answered),
  };
  const plan = await insertPlan(write.transaction, caller.userId, {
    title: clipped(`Goal: ${goal.target.number} ${goal.target.unit} by ${goal.target.by}`),
    projectId: await runProject(ctx),
    status: 'queued',
    level: 'strategic',
    style: 'strategic',
    paragraphs,
    ...(await intentFieldsOf(caller.userId, intent, write.transaction)),
    measures: measuresOf(answered),
    styleFields: recordOf(answered),
  });
  ctx.plans.push(plan);
  const approvalTaskId = await fileStrategicApproval(ctx, plan, {
    cap: v.parse(StoredConstraintsSchema, answered['S2']).spendCap,
    lines: v.parse(LinesAnswerSchema, answered['S7']).lines,
  });
  await ctx.bump({ status: 'committed', planId: plan.id });
  ctx.outcomes.push({
    kind: 'committed',
    planId: plan.id,
    taskIds: [],
    unassigned: [],
    approvalTaskId,
  });
};
