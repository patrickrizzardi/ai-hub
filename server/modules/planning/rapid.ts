import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import {
  AreasAnswerSchema,
  ObjectiveAnswerSchema,
  StoredHardToUndoSchema,
  UnknownsAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import { plannerAnswer, StoredApproachSchema } from '../../../shared/planning/checkpoint';
import {
  AcceptanceAnswerSchema,
  CardsAnswerSchema,
  CommandAnswerSchema,
  commitProblem,
  dependencyOrder,
  FoundationAnswerSchema,
  MeasuresAnswerSchema,
  MissionAnswerSchema,
  ParkedAnswerSchema,
  SituationAnswerSchema,
  SpikesAnswerSchema,
  SupportAnswerSchema,
} from '../../../shared/planning/rapid';
import { brainstormText } from '../../../shared/planning/brainstorm';
import { approachLines, bulleted, cutLines, lines, readBackLines } from './paragraphs';
import type { Paragraph } from './paragraphs';
import type { OverlapAnswer, SpikePlan } from '../../../shared/planning/rapid';
import { DocsAnswerSchema } from '../../../shared/planning/docs';
import type { DocsAnswer } from '../../../shared/planning/docs';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanParagraphs } from '../../../shared/validation/Board';
import BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import { insertPlan, writePlan } from '../board/plans';
import { approveAtReview } from '../board/planApproval';
import { projectTip } from '../board/execution';
import type { FinishContext, SessionWrite } from './finish';
import { storedMessageId } from './quotes';
import { DOCS_LENS, docsVerifiers, planTitleOf } from './reads';
import { lineProblem } from './lineage';
import { clipped } from '../clipText';
import { PlanningError } from './errors';
import {
  cardInput,
  commitRecorded,
  createCard,
  docsInput,
  lensesOf,
  noReviewReasonOf,
  spikeInput,
} from './cards';
import { readRanBefore } from './ranBefore';
import type { RanBeforeSpan } from './ranBefore';
import type { Created } from './cards';

export { createCard };
export type { CardInput } from './cards';

/*
 * The rapid operational sequence's writes, inside the session's write:
 *  - O1 (recordOverlap) creates the plan row the first time it is answered (title from R2, the
 *    caller's project, operational and rapid, the intent from R3 as quoted or approved, the mission
 *    from R2, and the plan a supersede call names), or sets that link on a later answer. The calls
 *    stand as the caller's: nobody confirms them, and the plan's situation paragraph records them.
 *  - The commit (finishRapid), once nothing the sequence needs is open: the checks across answers
 *    run again (shared/planning/rapid.ts commitProblem), and an answer that no longer fits is
 *    reopened with why instead. Then it is held while a plan O1 called finishFirst is neither done
 *    nor cancelled. A hold writes nothing: a rapid session that is open with every question answered
 *    is held by definition, and the owner finishing a plan it holds on wakes its run with a message
 *    naming the planning session (lookups.ts heldPlanners, sessions/boardWake.ts), not with a plan
 *    watch, so no card change in that plan wakes it and nothing is left behind once the session
 *    commits. The held plans are read with a share lock: the owner's edit that finishes one waits
 *    for this write to commit (board/plans.ts writePlan locks the row for update), so it finds the
 *    session held, and an edit that got there first is seen finished. Otherwise it creates a card per spike and per card, each in the plan
 *    and the caller's project, assigned to its owner when the owner is an agent the caller leads (a
 *    card the caller owns itself is left unassigned and queued or in the backlog: only a lead
 *    assigns a card, and only to an agent it leads (board/permission.ts assertMayAssign), so an
 *    agent cannot hand itself work, and the owner's approvals cover its intent and its hard-to-undo
 *    items, not who does the work; the reply names those cards, and the owner or the caller's lead
 *    assigns them), with its done criteria as the exit test (a spike's: its exit questions), its
 *    dependencies (each spike it waits on, each card it depends on), and its steps (a spike's:
 *    one answer line per exit question); cards that wait on nothing are queued together and the rest
 *    wait in the backlog, where the hub queues each once the last of its dependencies reaches the
 *    dependency gate (board/tasks.ts linkPlannedTask). Unless O13 answered none, one last card, the
 *    docs card: owned as O9's cards are, depending on every O9 card (so it is queued once they all
 *    reach the dependency gate), linking the docs O13 names and every path the O9 cards touch (up
 *    to the board's link cap, docs first), with the hub's done criteria (shared/planning/docs.ts
 *    docsCriteria) as its exit test and the docs lens when an allowed verifier carries it (none: its
 *    leader verifies it); a none answer's reason is written in the execution paragraph instead.
 *    A card with ranBefore (planning/ranBefore.ts) is work that finished before this commit: it is
 *    created inProgress at the earliest start of its sessions' runs (history line by the owner agent
 *    in the first session, no creation line, no steps), and once every card exists it is finished
 *    at the latest run end with O10's claims and the evidence sha (board/moves.ts finishRecorded:
 *    done, or needsReview with its verifier round when O12 gave it lenses), which queues the cards
 *    that wait on it. The runs are read again at the commit; a session with a run open refuses it.
 *    Each card is stamped with the commit the project's default branch is on (tasks.baseCommit,
 *    board/execution.ts), which accept_task compares the card's cited paths against. It then writes the plan row: every paragraph
 *    rendered from the answers, the measures, the level, style, intent and links, the planner's
 *    own reading of the intent and what it is unsure of (O4's reading and unsure, stamped with the
 *    commit's time as boardPlans.intentReading, this plan's own and never its parent's), and
 *    status queued and approval approved: the owner approved the whole draft at O14 before this
 *    commit ran, and no other card asks for the plan (board/planApproval.ts approveAtReview). The
 *    session is committed. The situation opens with the brainstorm (each
 *    probe's answer, whose words they are, and the planner's challenge); the mission says how the
 *    owner answered the intent read-back; the execution says which approach the owner picked over
 *    which recommendation; the support carries the owner's own out-of-scope and constraint words.
 *  - rapidDraft: the same paragraphs, before any card exists, for the owner's review of the whole
 *    draft (O14), which comes before the commit.
 */

export const NO_PROJECT_FOR_PLAN =
  'Every plan belongs to a project, and this session is in no project, so planning cannot make one. Move the session to a project with change_project (it applies from your next message), or ask the owner to, then answer again.';

/*
 * The project of the caller's run, which a plan the session writes belongs to. Refused when the run
 * is in none: routing asks it before it leaves for a sequence that writes a plan (finish.ts), and the
 * plan's create asks it again, since change_project can move the run to no project in between.
 */
export const runProject = async ({
  caller,
  write,
}: Pick<SessionWrite, 'caller' | 'write'>): Promise<number> => {
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  if (run?.projectId === null || run?.projectId === undefined) {
    throw new PlanningError(NO_PROJECT_FOR_PLAN);
  }
  return run.projectId;
};

const intentOf = (answered: Answered): StoredIntent =>
  (answered['R3'] as StoredIntent | undefined) ?? {};

// The plan record's intent fields, from R3: quoted with its message, or approved. A quote found in
// the message the running turn started with has no stored row yet, so the link is left empty then
// and filled once the CLI has stored it: here if it already has, else when the turn ends
// (lookups.ts linkIntentMessages).
export const intentFieldsOf = async (
  userId: number,
  intent: StoredIntent,
  transaction: Transaction,
): Promise<{ intentSource: 'quoted' | 'approved' | null; intentMessageId?: number }> => {
  if (intent.quote === undefined) {
    return { intentSource: intent.approved === true ? 'approved' : null };
  }
  const messageId =
    intent.messageId ??
    (intent.messageUuid === undefined
      ? null
      : await storedMessageId(userId, intent.messageUuid, transaction));
  return messageId === null
    ? { intentSource: 'quoted' }
    : { intentSource: 'quoted', intentMessageId: messageId };
};

const missionLines = (answered: Answered): Paragraph => {
  const deliverable = v.parse(ObjectiveAnswerSchema, answered['R2']).deliverables?.[0];
  return deliverable === undefined
    ? []
    : [
        `**You can now** ${deliverable.youCanNow}`,
        `**Exit test**: ${deliverable.exitTest.who}: ${deliverable.exitTest.does}`,
      ];
};

// O1: creates or updates the plan row.
export const recordOverlap = async (
  ctx: SessionWrite,
  answered: Answered,
  answer: OverlapAnswer,
): Promise<OverlapAnswer> => {
  const { write, caller, session } = ctx;
  const supersedesPlanId = answer.calls.find((call) => call.call === 'supersede')?.planId ?? null;
  const plan = await (session.planId === null
    ? createRow(ctx, answered, supersedesPlanId)
    : writePlan(write.transaction, caller.userId, session.planId, {
        fields: { supersedesPlanId },
      }).then(({ plan: written }) => written));
  ctx.plans.push(plan);
  return { calls: answer.calls };
};

// O1's first answer: the plan row.
const createRow = async (
  ctx: SessionWrite,
  answered: Answered,
  supersedesPlanId: number | null,
): Promise<BoardPlan> => {
  const { write, caller } = ctx;
  const intent = intentOf(answered);
  const plan = await insertPlan(write.transaction, caller.userId, {
    title: clipped(planTitleOf(answered)),
    projectId: await runProject(ctx),
    level: 'operational',
    style: 'rapid',
    paragraphs: {
      intent: intent.quote ?? intent.proposal ?? '',
      mission: lines(missionLines(answered)),
    },
    ...(await intentFieldsOf(caller.userId, intent, write.transaction)),
    supersedesPlanId,
  });
  await ctx.bump({ planId: plan.id });
  ctx.outcomes.push({ kind: 'planCreated', planId: plan.id });
  return plan;
};

const situationOf = (answered: Answered): string => {
  const { areas, agents } = v.parse(AreasAnswerSchema, answered['R4']);
  const { items } = v.parse(SituationAnswerSchema, answered['O3']);
  const overlap = answered['O1'] as OverlapAnswer;
  const { marks } = v.parse(ParkedAnswerSchema, answered['O2']);
  const foundation = v.parse(FoundationAnswerSchema, answered['O6']);
  const hard = v.parse(StoredHardToUndoSchema, answered['R5']);
  const unknowns = v.parse(UnknownsAnswerSchema, answered['R6']);
  const brainstorm = brainstormText(answered);
  return [
    ...(brainstorm === null ? [] : [brainstorm]),
    `**Areas**: ${areas.map((area) => area.path ?? area.system ?? '').join(', ')}, worked by ${agents === 1 ? 'one agent' : `${agents} agents`}`,
    `**What exists today**:\n${bulleted(
      items.map((item) => {
        const name =
          item.path === undefined ? (item.table ?? item.endpoint ?? '') : `\`${item.path}\``;
        return `${item.table === undefined ? '' : 'table '}${item.endpoint === undefined ? '' : 'endpoint '}${name}: ${item.note}`;
      }),
      'nothing named',
    )}`,
    `**Similar open plans**:\n${bulleted(
      overlap.calls.map(
        (call) =>
          `plan #${call.planId}: ${call.call}${call.why === undefined ? '' : ` (${call.why})`}`,
      ),
      'none flagged',
    )}`,
    `**Parked board cards**:\n${bulleted(
      marks.map((mark) => `${mark.entry}: ${mark.mark}`),
      'no entries for these areas',
    )}`,
    `**Foundation**:\n${bulleted(
      foundation.seams.map((seam) => {
        if (seam.proven !== undefined) return `${seam.seam}: proven by ${seam.proven}`;
        if (seam.unproven === true) return `${seam.seam}: unproven, spiked first`;
        return `${seam.seam}: not applicable, ${seam.notApplicable ?? ''}`;
      }),
      'none',
    )}`,
    `**Shared state**: ${foundation.sharedState}`,
    `**Hard to undo**${hard.approved === true ? ' (approved by the owner)' : ''}:\n${bulleted(
      (hard.items ?? []).map((item, index) => `${index + 1}. ${item.what} (${item.kind})`),
      'none',
    )}`,
    `**Unknowns**:\n${bulleted(
      (unknowns.items ?? []).map((item, index) => `${index + 1}. ${item.question}`),
      'none',
    )}`,
  ].join('\n\n');
};

const missionOf = (answered: Answered): string => {
  const mission = v.parse(MissionAnswerSchema, plannerAnswer(answered['O4']));
  return lines([
    ...missionLines(answered),
    '',
    `**Who**: ${mission.who}`,
    `**What**: ${mission.what}`,
    `**Why**: ${mission.why}`,
    `**End state**: ${mission.endState}`,
    ...(mission.parentPlanId === undefined || mission.parentPlanId === null
      ? []
      : [
          '',
          `**Carried intent** (plan #${mission.parentPlanId} and its parent, word for word):`,
          ...(mission.carriedIntent ?? []).map((intent) => `> ${intent}`),
        ]),
    ...readBackLines(answered['O4']),
  ]);
};

// A card's or spike's number in the commit, or nothing in a draft, which has no cards yet.
const ref = (made: ReadonlyMap<string, number>, key: string): string => {
  const id = made.get(key);
  return id === undefined ? '' : ` (card #${id})`;
};

const executionOf = (
  answered: Answered,
  spikes: ReadonlyArray<SpikePlan>,
  created: Created,
): string => {
  const approach = v.parse(StoredApproachSchema, answered['O8']);
  const { cards } = v.parse(CardsAnswerSchema, answered['O9']);
  const { checks } = v.parse(AcceptanceAnswerSchema, answered['O10']);
  return [
    approachLines(answered['O8']).join('\n'),
    ...(approach.approaches.length > 1
      ? [
          `**Weighed**:\n${bulleted(
            approach.approaches.map(
              (option) =>
                `${option.name}${option.tradeoffs === undefined ? '' : `: ${option.tradeoffs}`}`,
            ),
            '',
          )}`,
        ]
      : []),
    `**Spikes**:\n${bulleted(
      spikes.map(
        (spike) =>
          `${spike.key}${ref(created.spikes, spike.key)}: ${spike.title}, ${spike.timeBoxMinutes} minutes, predicted: ${spike.predicted}${spike.covers.owner === undefined ? '' : `, asked for by the owner: ${spike.covers.owner}`}`,
      ),
      'none',
    )}`,
    ...cutLines(answered),
    `**Cards**:\n${bulleted(
      cards.map((card) => {
        const deps = (card.dependsOn ?? []).map((dep) => `${dep.card} (${dep.reason}: ${dep.why})`);
        const waits = card.waitsOn ?? [];
        const criteria = checks.find((entry) => entry.card === card.key)?.checks ?? [];
        return [
          `${card.key}${ref(created.cards, card.key)}: ${card.title}, owner agent #${card.owner}. ${card.outcome}`,
          ...(deps.length === 0 ? [] : [`  depends on ${deps.join('; ')}`]),
          ...(waits.length === 0 ? [] : [`  waits on ${waits.join(', ')}`]),
          ...(card.hardToUndo === undefined
            ? []
            : [`  carries out R5 item ${card.hardToUndo}, hard to undo and approved by the owner`]),
          `  done when: ${criteria.join('; ')}`,
        ].join('\n');
      }),
      'none',
    )}`,
    docsLine(v.parse(DocsAnswerSchema, answered['O13']), created.docs),
  ].join('\n\n');
};

// What the execution paragraph says of O13: the docs card and its docs, or why there is none.
const docsLine = (answer: DocsAnswer, card: number | null): string =>
  answer.none === true
    ? `**Docs**: no docs card, since no doc needs changing: ${answer.reason ?? ''}`
    : `**Docs** (${card === null ? 'a docs card' : `card #${card}`}, owner agent #${answer.owner ?? '?'}, after every card above):\n${bulleted(
        (answer.docs ?? []).map((doc) => `${doc.path} (${doc.change}): ${doc.why}`),
        '',
      )}`;

const supportOf = (answered: Answered): string => {
  const support = v.parse(SupportAnswerSchema, answered['O11']);
  return [
    `**Tools**:\n${bulleted(support.tools, 'none named')}`,
    `**Environments**:\n${bulleted(
      support.environments.map(
        (environment) =>
          `${environment.name}: made by ${environment.createdBy}; thrown away by ${environment.destroyedBy}`,
      ),
      'none',
    )}`,
    `**Out of scope** (parked):\n${bulleted(support.outOfScope, 'nothing named')}`,
    ...((support.ownerOutOfScope ?? []).length === 0
      ? []
      : [
          `**Out of scope, in the owner's words** (B4):\n${bulleted(support.ownerOutOfScope ?? [], '')}`,
        ]),
    ...((support.ownerConstraints ?? []).length === 0
      ? []
      : [
          `**Constraints, in the owner's words** (B5):\n${bulleted(support.ownerConstraints ?? [], '')}`,
        ]),
  ].join('\n\n');
};

const commandSignalOf = (answered: Answered): string => {
  const command = v.parse(CommandAnswerSchema, answered['O12']);
  return `**Verifiers**:\n${bulleted(
    command.verify.map(
      (entry) =>
        `${entry.card}: ${entry.lenses.length === 0 ? `no verifier (${entry.noneBecause ?? 'no reason'})` : entry.lenses.join(', ')}`,
    ),
    'none',
  )}`;
};

// The plans O1 called finishFirst that are neither done nor cancelled, share-locked (see the header).
const unfinishedFirst = async (ctx: FinishContext, answered: Answered): Promise<Array<number>> => {
  const overlap = answered['O1'] as OverlapAnswer;
  const ids = overlap.calls
    .filter((call) => call.call === 'finishFirst')
    .map((call) => call.planId);
  if (ids.length === 0) return [];
  const open = await BoardPlan.findAll({
    attributes: ['id'],
    where: {
      userId: ctx.caller.userId,
      id: { [Op.in]: ids },
      status: { [Op.notIn]: ['done', 'cancelled'] },
    },
    transaction: ctx.write.transaction,
    lock: ctx.write.transaction.LOCK.SHARE,
  });
  return open.map((plan) => plan.id).toSorted((a, b) => a - b);
};

// The commit's cards (see the header): each spike, each O9 card after the cards it depends on, and
// the docs card unless O13 answered none.
const createCards = async (
  ctx: FinishContext,
  plan: BoardPlan,
  answered: Answered,
  {
    spikePlans,
    spans,
  }: { spikePlans: ReadonlyArray<SpikePlan>; spans: ReadonlyMap<string, RanBeforeSpan> },
): Promise<Created> => {
  const { caller } = ctx;
  const { cards } = v.parse(CardsAnswerSchema, answered['O9']);
  const { checks } = v.parse(AcceptanceAnswerSchema, answered['O10']);
  const { verify } = v.parse(CommandAnswerSchema, answered['O12']);
  const docs = v.parse(DocsAnswerSchema, answered['O13']);
  const created: Created = { spikes: new Map(), cards: new Map(), docs: null, unassigned: [] };
  // read once for the whole commit; null (a project with no readable repository) stamps nothing
  const baseCommit = await projectTip(caller.userId, plan.projectId);
  for (const spike of spikePlans) {
    const task = await createCard(ctx, plan, spikeInput(plan, spike), baseCommit);
    created.spikes.set(spike.key, task.id);
    if (spike.owner === caller.agentId) created.unassigned.push(task.id);
  }
  const recorded: Array<Parameters<typeof commitRecorded>[1][number]> = [];
  for (const card of dependencyOrder(cards)) {
    const entry = checks.find((check) => check.card === card.key);
    const span = spans.get(card.key);
    const task = await createCard(
      ctx,
      plan,
      cardInput(plan, card, {
        criteria: entry?.checks ?? [],
        created,
        lenses: lensesOf(verify, card.key),
        noneReason: noReviewReasonOf(verify, card.key),
        span,
      }),
      baseCommit,
    );
    created.cards.set(card.key, task.id);
    if (span !== undefined) {
      recorded.push({ task, owner: card.owner, span, claims: entry?.claims });
    } else if (card.owner === caller.agentId) {
      created.unassigned.push(task.id);
    }
  }
  if (docs.none !== true) {
    const lensed = (await docsVerifiers({ userId: caller.userId, planId: plan.id })).length > 0;
    const task = await createCard(
      ctx,
      plan,
      docsInput(plan, docs, { cards, created, lenses: lensed ? [DOCS_LENS] : [] }),
      baseCommit,
    );
    created.docs = task.id;
    if (docs.owner === caller.agentId) created.unassigned.push(task.id);
  }
  // after every card exists, so finishing a recorded card queues the cards that waited on it
  await commitRecorded(ctx, recorded);
  return created;
};

// The rapid sequence's commit (see the header).
export const finishRapid = async (ctx: FinishContext): Promise<void> => {
  const { write, caller, session } = ctx;
  const answered = Object.fromEntries(
    ctx.rows.filter((row) => row.status === 'answered').map((row) => [row.questionKey, row.answer]),
  );
  const problem = commitProblem(answered);
  if (problem !== null) {
    await ctx.reopen(problem.key, `The commit was refused: ${problem.why}`);
    ctx.outcomes.push({ kind: 'commitRefused', key: problem.key, why: problem.why });
    return;
  }
  const ranBefore = await readRanBefore(
    caller,
    v.parse(CardsAnswerSchema, answered['O9']).cards,
    write.transaction,
  );
  if ('problem' in ranBefore) {
    await ctx.reopen('O9', `The commit was refused: ${ranBefore.problem}`);
    ctx.outcomes.push({ kind: 'commitRefused', key: 'O9', why: ranBefore.problem });
    return;
  }
  const held = await unfinishedFirst(ctx, answered);
  if (held.length > 0) {
    ctx.outcomes.push({ kind: 'held', planIds: held });
    return;
  }
  const mission = v.parse(MissionAnswerSchema, plannerAnswer(answered['O4']));
  if (mission.parentPlanId !== undefined && mission.parentPlanId !== null) {
    const refused = await lineProblem(
      ctx,
      { parentPlanId: mission.parentPlanId, lineKey: mission.lineKey ?? '' },
      { chosenAtMission: session.parentPlanId === null },
    );
    if (refused !== null) {
      await ctx.reopen('O4', `The commit was refused: ${refused}`);
      ctx.outcomes.push({ kind: 'commitRefused', key: 'O4', why: refused });
      return;
    }
  }
  if (session.planId === null) throw new Error(`Plan session ${session.id} has no plan to commit`);
  const plan = await BoardPlan.findOne({
    where: { id: session.planId, userId: caller.userId },
    transaction: write.transaction,
  });
  if (plan === null) throw new Error(`Plan session ${session.id}'s plan is gone`);
  const spikePlans = v.parse(SpikesAnswerSchema, plannerAnswer(answered['O7'])).spikes;
  const created = await createCards(ctx, plan, answered, { spikePlans, spans: ranBefore.spans });
  const paragraphs: PlanParagraphs = {
    situation: situationOf(answered),
    mission: missionOf(answered),
    intent: plan.paragraphs?.intent ?? '',
    execution: executionOf(answered, spikePlans, created),
    support: supportOf(answered),
    commandSignal: commandSignalOf(answered),
  };
  const intent = intentOf(answered);
  const overlap = answered['O1'] as OverlapAnswer;
  // the hub's clock, not the planner's: the reading is stamped as the plan commits
  const writtenAt = new Date().toISOString();
  const { plan: written, linked } = await writePlan(write.transaction, caller.userId, plan.id, {
    fields: {
      status: 'queued',
      level: 'operational',
      style: 'rapid',
      paragraphs: { ...paragraphs, intent: intent.quote ?? intent.proposal ?? paragraphs.intent },
      ...(await intentFieldsOf(caller.userId, intent, write.transaction)),
      measures: v.parse(MeasuresAnswerSchema, answered['O5']).measures.map(({ kind, text }) => ({
        kind,
        text,
      })),
      intentReading: { reading: mission.reading, unsure: mission.unsure, writtenAt },
      parentPlanId: mission.parentPlanId ?? null,
      lineKey: mission.lineKey ?? null,
      noParentReason: mission.noParentReason ?? null,
      supersedesPlanId: overlap.calls.find((call) => call.call === 'supersede')?.planId ?? null,
    },
  });
  ctx.plans.push(written, ...linked);
  await approveAtReview(write, written);
  await ctx.bump({ status: 'committed' });
  ctx.outcomes.push({
    kind: 'committed',
    planId: plan.id,
    taskIds: [
      ...created.spikes.values(),
      ...created.cards.values(),
      ...(created.docs === null ? [] : [created.docs]),
    ],
    unassigned: created.unassigned,
  });
};

// Which questions each part of a rapid draft comes from, for the owner's notes at its review.
const RAPID_SECTIONS =
  'Situation: the brainstorm (B1 to B6), R4, R5, R6, O1, O2, O3, O6; Mission: R2, O4; Intent: R3; Measures: O5; Execution: O7, O8, O9, O10, O13; Support: O11; Command and signal: O12.';

// The plan as the commit would write it, before any card exists, for the owner's review (O14).
export const rapidDraft = (
  answered: Answered,
  planId: number | null,
): { name: string; sections: string; draft: string } => {
  const { spikes } = v.parse(SpikesAnswerSchema, plannerAnswer(answered['O7']));
  const none: Created = { spikes: new Map(), cards: new Map(), docs: null, unassigned: [] };
  const intent = intentOf(answered);
  const { measures } = v.parse(MeasuresAnswerSchema, answered['O5']);
  return {
    name: planId === null ? 'the plan' : `plan #${planId}`,
    sections: RAPID_SECTIONS,
    draft: [
      `## Intent\n\n${intent.quote ?? intent.proposal ?? ''}`,
      `## Situation\n\n${situationOf(answered)}`,
      `## Mission\n\n${missionOf(answered)}`,
      `## Measures\n\n${bulleted(
        measures.map((measure) => `${measure.kind}: ${measure.text}`),
        'none',
      )}`,
      `## Execution\n\n${executionOf(answered, spikes, none)}`,
      `## Support\n\n${supportOf(answered)}`,
      `## Command and signal\n\n${commandSignalOf(answered)}`,
    ].join('\n\n'),
  };
};
