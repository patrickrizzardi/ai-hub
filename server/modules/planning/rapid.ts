import { Op } from 'sequelize';
import * as v from 'valibot';
import {
  AreasAnswerSchema,
  HardToUndoAnswerSchema,
  ObjectiveAnswerSchema,
  UnknownsAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import {
  AcceptanceAnswerSchema,
  ApproachAnswerSchema,
  CardsAnswerSchema,
  commitProblem,
  DEFAULT_TRIGGERS,
  dependencyOrder,
  FoundationAnswerSchema,
  MeasuresAnswerSchema,
  MissionAnswerSchema,
  ParkedAnswerSchema,
  SituationAnswerSchema,
  spikesNeeded,
  SpikesAnswerSchema,
  SupportAnswerSchema,
} from '../../../shared/planning/rapid';
import type {
  CardPlan,
  OverlapAnswer,
  SpikePlan,
  StoredCommand,
  StoredOverlap,
} from '../../../shared/planning/rapid';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanParagraphs } from '../../../shared/validation/Board';
import BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import { fileForLead, fileForOwner } from '../board/moves';
import { insertPlan, writePlan } from '../board/plans';
import { insertTask, linkPlannedTask } from '../board/tasks';
import { applyTodoChanges } from '../board/todos';
import { watchInWrite } from '../board/watches';
import { runningSessionsOf } from '../sessions/liveAgents';
import type { FinishContext, SessionWrite } from './finish';
import { leadsOf, planTitleOf } from './reads';
import { CARD_STEPS, clipped } from './steps';

/*
 * The rapid operational sequence's writes (.claude/plans/planning-tool-decisions.md, "Rapid
 * operational questions" and "The plan record"), inside the session's write:
 *  - O1 (recordOverlap) creates the plan row the first time it is answered (title from R2, the
 *    caller's project, operational and rapid, the intent from R3 as quoted or approved, the mission
 *    from R2, and the plan a supersede call names), or sets that link on a later answer. When
 *    anything was flagged, the calls go on a card for the caller's lead to confirm, blocked on lead
 *    (board/moves.ts fileForLead), or on the owner through the approval flow when no seat leads the
 *    caller, and the session waits (sessions.ts settle takes the answer in). The calls are the card's
 *    blocked reason, written by the hub from the stored answer. Every running session of a lead, and
 *    the run that dispatched the caller when it is a lead's, watches the card, so the filing wakes
 *    it; with none, the card waits for a lead's next run, and the stored answer says so (nextRun).
 *  - The commit (finishRapid), once nothing the sequence needs is open: the checks across answers
 *    run again (shared/planning/rapid.ts commitProblem), and an answer that no longer fits is
 *    reopened with why instead. Then it is held while a plan O1 called finishFirst is neither done
 *    nor cancelled. A hold writes nothing: a rapid session that is open with every question answered
 *    is held by definition, and the owner finishing a plan it holds on wakes its run with a message
 *    naming the planning session (sessions.ts heldPlanners, sessions/boardWake.ts), not with a plan
 *    watch, so no card change in that plan wakes it and nothing is left behind once the session
 *    commits. The held plans are read with a share lock: the owner's edit that finishes one waits
 *    for this write to commit (board/plans.ts writePlan locks the row for update), so it finds the
 *    session held, and an edit that got there first is seen finished. Otherwise it creates a card per spike and per card, each in the plan
 *    and the caller's project, assigned to its owner when the owner is an agent the caller leads (an
 *    agent cannot assign itself, so a card the caller owns is left unassigned, as the card route
 *    leaves its card), with its acceptance checks as the exit test (a spike's: its exit questions),
 *    its dependencies (each spike it waits on, each card it depends on), and its steps (a spike's:
 *    one answer line per exit question); cards that wait on nothing are queued together and the rest
 *    wait in the backlog, where the hub queues each once the last of its dependencies reaches the
 *    dependency gate (board/tasks.ts linkPlannedTask). It then writes the plan row: every paragraph
 *    rendered from the answers, the measures, the budget, the level, style, intent and links, and
 *    status queued. The session is committed.
 */

type Paragraph = Array<string | null>;

const lines = (parts: Paragraph): string => parts.filter((part) => part !== null).join('\n');

const bulleted = (items: ReadonlyArray<string>, none: string): string =>
  items.length === 0 ? none : items.map((item) => `- ${item}`).join('\n');

// The projectId of the caller's run.
const runProject = async (ctx: SessionWrite): Promise<number | null> =>
  (
    await Session.findOne({
      attributes: ['projectId'],
      where: { id: ctx.caller.sessionId, userId: ctx.caller.userId },
      transaction: ctx.write.transaction,
    })
  )?.projectId ?? null;

const intentOf = (answered: Answered): StoredIntent =>
  (answered['R3'] as StoredIntent | undefined) ?? {};

// The plan record's intent fields, from R3: quoted with its message, or approved.
const intentFields = (
  intent: StoredIntent,
): { intentSource: 'quoted' | 'approved' | null; intentMessageId?: number } =>
  intent.quote !== undefined && intent.messageId !== undefined
    ? { intentSource: 'quoted', intentMessageId: intent.messageId }
    : { intentSource: intent.approved === true ? 'approved' : null };

const missionLines = (answered: Answered): Paragraph => {
  const deliverable = v.parse(ObjectiveAnswerSchema, answered['R2']).deliverables?.[0];
  return deliverable === undefined
    ? []
    : [
        `**You can now** ${deliverable.youCanNow}`,
        `**Exit test**: ${deliverable.exitTest.who}: ${deliverable.exitTest.does}`,
      ];
};

// The calls as the hub writes them into the card's blocked reason, from the stored answer: the text
// the leader confirms, which no agent can edit (a card's fields can be edited by its assignee and
// its creator, the planner; its blocked reason only by a move, and the planner cannot move it).
const callsText = (answer: OverlapAnswer): string =>
  [
    'Confirm or reject these overlap calls:',
    ...answer.calls.map(
      (call) =>
        `- Plan #${call.planId}: ${call.call}${call.why === undefined ? '' : ` (${call.why})`}`,
    ),
  ].join('\n');

const confirmNotes = (sessionId: number, plan: BoardPlan, by: 'lead' | 'patrick'): string =>
  [
    `Planning session ${sessionId}, writing plan #${plan.id} "${plan.title}", found open plans that look like it and made calls on them. The calls are this card's blocked reason, which the hub wrote from the answer the session stored; what you confirm is that stored answer, whatever these notes say.`,
    '',
    by === 'lead'
      ? 'To confirm the calls, move this card to inProgress. To reject them, move it anywhere else with a reason: the agent answers the overlap question again with your reason, and the hub ends the card cancelled.'
      : 'Approve to confirm the calls. Reject with a note to send the agent back to answer the overlap question again; the note reaches the agent. Any other move withdraws the question, and the agent answers it again.',
  ].join('\n');

// The sessions woken by the card as it is filed for the caller's lead: every running session of a
// lead, and the run that dispatched the caller when it is a lead's. Each watches the card, so the
// hub's move into blocked wakes it now and the card's later moves wake it again.
const wakeLeads = async (
  ctx: SessionWrite,
  leads: ReadonlyArray<number>,
  taskId: number,
): Promise<number> => {
  const { write, caller } = ctx;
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
  const woken = new Set(leads.flatMap((lead) => runningSessionsOf(lead)));
  if (parent?.agentId !== null && parent?.agentId !== undefined && leads.includes(parent.agentId)) {
    woken.add(parent.id);
  }
  for (const sessionId of woken) {
    await watchInWrite(write.transaction, caller.userId, sessionId, { kind: 'task', id: taskId });
  }
  return woken.size;
};

// Files the overlap calls for confirmation and makes the session wait; answers who confirms, and
// whether a lead was woken (false: the card waits for a lead's next run).
const fileConfirmation = async (
  ctx: SessionWrite,
  plan: BoardPlan,
  answer: OverlapAnswer,
): Promise<{ taskId: number; confirmBy: 'lead' | 'patrick'; nextRun: boolean }> => {
  const { write, caller, session } = ctx;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const leads = await leadsOf(caller.userId, caller.agentId);
  const confirmBy = leads.length === 0 ? 'patrick' : 'lead';
  const task = await insertTask(write, actor, {
    title: clipped(`Confirm overlap calls: ${plan.title}`),
    notes: confirmNotes(session.id, plan, confirmBy),
    projectId: plan.projectId,
    planId: plan.id,
  });
  let nextRun = false;
  if (confirmBy === 'patrick') {
    await fileForOwner(write, actor, task, callsText(answer));
  } else {
    await fileForLead(write, actor, task, callsText(answer));
    await watchInWrite(write.transaction, caller.userId, caller.sessionId, {
      kind: 'task',
      id: task.id,
    });
    nextRun = (await wakeLeads(ctx, leads, task.id)) === 0;
  }
  await ctx.bump({ status: 'awaiting' });
  ctx.outcomes.push({ kind: 'awaiting', on: 'overlap', taskId: task.id, by: confirmBy, nextRun });
  return { taskId: task.id, confirmBy, nextRun };
};

// O1: creates or updates the plan row, and files the calls for confirmation when there are any.
export const recordOverlap = async (
  ctx: SessionWrite,
  answered: Answered,
  answer: OverlapAnswer,
): Promise<StoredOverlap> => {
  const { write, caller, session } = ctx;
  const supersedesPlanId = answer.calls.find((call) => call.call === 'supersede')?.planId ?? null;
  const plan = await (session.planId === null
    ? createRow(ctx, answered, supersedesPlanId)
    : writePlan(write.transaction, caller.userId, session.planId, {
        fields: { supersedesPlanId },
      }).then(({ plan: written }) => written));
  ctx.plans.push(plan);
  if (answer.calls.length === 0) return { calls: answer.calls };
  return { calls: answer.calls, ...(await fileConfirmation(ctx, plan, answer)) };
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
    ...intentFields(intent),
    supersedesPlanId,
  });
  await ctx.bump({ planId: plan.id });
  ctx.outcomes.push({ kind: 'planCreated', planId: plan.id });
  return plan;
};

const situationOf = (answered: Answered): string => {
  const { areas, agents } = v.parse(AreasAnswerSchema, answered['R4']);
  const { items } = v.parse(SituationAnswerSchema, answered['O3']);
  const overlap = answered['O1'] as StoredOverlap;
  const { marks } = v.parse(ParkedAnswerSchema, answered['O2']);
  const foundation = v.parse(FoundationAnswerSchema, answered['O6']);
  const hard = v.parse(HardToUndoAnswerSchema, answered['R5']);
  const unknowns = v.parse(UnknownsAnswerSchema, answered['R6']);
  return [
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
    `**Parked ledger**:\n${bulleted(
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
    `**Hard to undo**:\n${bulleted(
      (hard.items ?? []).map((item) => `${item.what} (${item.kind})`),
      'none',
    )}`,
    `**Unknowns**:\n${bulleted(
      (unknowns.items ?? []).map((item, index) => `${index + 1}. ${item.question}`),
      'none',
    )}`,
  ].join('\n\n');
};

const missionOf = (answered: Answered): string => {
  const mission = v.parse(MissionAnswerSchema, answered['O4']);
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
  ]);
};

interface Created {
  spikes: Map<string, number>;
  cards: Map<string, number>;
}

const executionOf = (
  answered: Answered,
  spikes: ReadonlyArray<SpikePlan>,
  created: Created,
): string => {
  const approach = v.parse(ApproachAnswerSchema, answered['O8']);
  const { cards } = v.parse(CardsAnswerSchema, answered['O9']);
  const { checks } = v.parse(AcceptanceAnswerSchema, answered['O10']);
  return [
    `**Approach**: ${approach.pick}. ${approach.why}`,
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
          `${spike.key} (card #${created.spikes.get(spike.key) ?? '?'}): ${spike.title}, ${spike.timeBoxMinutes} minutes, predicted: ${spike.predicted}`,
      ),
      'none',
    )}`,
    `**Cards**:\n${bulleted(
      cards.map((card) => {
        const deps = (card.dependsOn ?? []).map((dep) => `${dep.card} (${dep.reason}: ${dep.why})`);
        const waits = card.waitsOn ?? [];
        const acceptance = checks.find((entry) => entry.card === card.key)?.checks ?? [];
        return [
          `${card.key} (card #${created.cards.get(card.key) ?? '?'}): ${card.title}, owner agent #${card.owner}. ${card.outcome}`,
          ...(deps.length === 0 ? [] : [`  depends on ${deps.join('; ')}`]),
          ...(waits.length === 0 ? [] : [`  waits on ${waits.join(', ')}`]),
          `  done when: ${acceptance.join('; ')}`,
        ].join('\n');
      }),
      'none',
    )}`,
  ].join('\n\n');
};

const supportOf = (answered: Answered): string => {
  const support = v.parse(SupportAnswerSchema, answered['O11']);
  return [
    `**Budget**: ${support.budget.minutes} minutes${support.budget.costUsd === undefined ? '' : `, $${support.budget.costUsd}`} (a guess until 20 comparable runs exist)`,
    `**Tools**:\n${bulleted(support.tools, 'none named')}`,
    `**Environments**:\n${bulleted(
      support.environments.map(
        (environment) =>
          `${environment.name}: made by ${environment.createdBy}; thrown away by ${environment.destroyedBy}`,
      ),
      'none',
    )}`,
    `**Out of scope** (parked):\n${bulleted(support.outOfScope, 'nothing named')}`,
  ].join('\n\n');
};

const commandSignalOf = (answered: Answered): string => {
  const command = answered['O12'] as StoredCommand;
  return [
    `**Leader triggers**:\n${bulleted(command.triggers ?? DEFAULT_TRIGGERS, '')}`,
    `**Stop rules** (from the leader):\n${bulleted(
      command.stopRules.map((rule) => rule.quote),
      '',
    )}`,
    `**Reviewers**: ${command.reviewers.join(', ')}`,
  ].join('\n\n');
};

interface CardInput {
  title: string;
  notes: string;
  owner: number;
  exitTest: string;
  steps: ReadonlyArray<string>;
  dependsOn: ReadonlyArray<number>;
}

// Creates one card of the plan, with its dependencies and steps.
const createCard = async (ctx: FinishContext, plan: BoardPlan, input: CardInput): Promise<Task> => {
  const { write, caller } = ctx;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const own = input.owner === caller.agentId;
  const task = await insertTask(write, actor, {
    title: clipped(input.title),
    notes: [
      input.notes,
      '',
      own
        ? `**Owner**: agent #${input.owner}, the planner; unassigned, since an agent does not assign itself`
        : `**Owner**: agent #${input.owner}`,
    ].join('\n'),
    status: input.dependsOn.length === 0 ? 'queued' : 'backlog',
    projectId: plan.projectId,
    planId: plan.id,
    assignedAgentId: own ? null : input.owner,
    exitTest: input.exitTest,
  });
  if (input.dependsOn.length > 0) await linkPlannedTask(write, task, input.dependsOn);
  ctx.todos.push(...(await applyTodoChanges(write, task.id, { add: [...input.steps] })));
  return task;
};

const spikeInput = (plan: BoardPlan, spike: SpikePlan): CardInput => ({
  title: `Spike: ${spike.title}`,
  notes: [
    `Spike ${spike.key} of plan #${plan.id} "${plan.title}", covering ${spike.covers.unknown === undefined ? `the unproven seam "${spike.covers.seam ?? ''}"` : `unknown ${spike.covers.unknown}`}.`,
    '',
    `**Exit questions**:\n${bulleted(spike.exitQuestions, '')}`,
    `**Predicted answer**, written before it starts: ${spike.predicted}`,
    `**Time box**: ${spike.timeBoxMinutes} minutes. When it runs out, take the fallback: ${spike.fallback}`,
    'Someone other than the spiker checks the evidence before the findings count. Kept spike code is reviewed like new code: put the tested snippet with its file and commit in the findings.',
  ].join('\n'),
  owner: spike.owner,
  exitTest: spike.exitQuestions.join('\n'),
  steps: spike.exitQuestions.map((question) => `Answer: ${question}`),
  dependsOn: [],
});

const cardInput = (
  plan: BoardPlan,
  card: CardPlan,
  { acceptance, created }: { acceptance: ReadonlyArray<string>; created: Created },
): CardInput => {
  const deps = card.dependsOn ?? [];
  const waits = card.waitsOn ?? [];
  return {
    title: card.title,
    notes: lines([
      `Card ${card.key} of plan #${plan.id} "${plan.title}".`,
      '',
      `**Outcome**: ${card.outcome}`,
      `**Touches**: ${card.touches.map((touch) => touch.path ?? touch.system ?? '').join(', ')}`,
      deps.length === 0 && waits.length === 0
        ? null
        : 'The hub queues this card once every card it waits on reaches the dependency gate.',
      deps.length === 0
        ? null
        : `**Depends on**:\n${bulleted(
            deps.map(
              (dep) =>
                `${dep.card} (card #${created.cards.get(dep.card) ?? '?'}), ${dep.reason}: ${dep.why}`,
            ),
            '',
          )}`,
      waits.length === 0
        ? null
        : `**Waits on spikes**: ${waits.map((key) => `${key} (card #${created.spikes.get(key) ?? '?'})`).join(', ')}`,
      (card.fromParked ?? []).length === 0
        ? null
        : `**Takes on parked entries**:\n${bulleted(card.fromParked ?? [], '')}`,
      `**Acceptance checks** (set by the plan; changing them needs the leader):\n${bulleted(acceptance, '')}`,
    ]),
    owner: card.owner,
    exitTest: acceptance.join('\n'),
    steps: CARD_STEPS,
    dependsOn: [
      ...waits.map((key) => createdId(created.spikes, key, card.key)),
      ...deps.map((dep) => createdId(created.cards, dep.card, card.key)),
    ],
  };
};

// The card made for a spike or card key; a key with none is a commit the checks should have
// refused (shared/planning/rapid.ts commitProblem), and stops it rather than dropping the link.
const createdId = (made: ReadonlyMap<string, number>, key: string, from: string): number => {
  const id = made.get(key);
  if (id === undefined) {
    throw new Error(`Card ${from} waits on ${key}, which the commit did not make`);
  }
  return id;
};

// The plans O1 called finishFirst that are neither done nor cancelled, share-locked (see the header).
const unfinishedFirst = async (ctx: FinishContext, answered: Answered): Promise<Array<number>> => {
  const overlap = answered['O1'] as StoredOverlap;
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
  const held = await unfinishedFirst(ctx, answered);
  if (held.length > 0) {
    ctx.outcomes.push({ kind: 'held', planIds: held });
    return;
  }
  if (session.planId === null) throw new Error(`Plan session ${session.id} has no plan to commit`);
  const plan = await BoardPlan.findOne({
    where: { id: session.planId, userId: caller.userId },
    transaction: write.transaction,
  });
  if (plan === null) throw new Error(`Plan session ${session.id}'s plan is gone`);
  const spikePlans = spikesNeeded(answered)
    ? v.parse(SpikesAnswerSchema, answered['O7']).spikes
    : [];
  const { cards } = v.parse(CardsAnswerSchema, answered['O9']);
  const { checks } = v.parse(AcceptanceAnswerSchema, answered['O10']);
  const created: Created = { spikes: new Map(), cards: new Map() };
  for (const spike of spikePlans) {
    created.spikes.set(spike.key, (await createCard(ctx, plan, spikeInput(plan, spike))).id);
  }
  for (const card of dependencyOrder(cards)) {
    const acceptance = checks.find((entry) => entry.card === card.key)?.checks ?? [];
    const task = await createCard(ctx, plan, cardInput(plan, card, { acceptance, created }));
    created.cards.set(card.key, task.id);
  }
  const mission = v.parse(MissionAnswerSchema, answered['O4']);
  const support = v.parse(SupportAnswerSchema, answered['O11']);
  const paragraphs: PlanParagraphs = {
    situation: situationOf(answered),
    mission: missionOf(answered),
    intent: plan.paragraphs?.intent ?? '',
    execution: executionOf(answered, spikePlans, created),
    support: supportOf(answered),
    commandSignal: commandSignalOf(answered),
  };
  const intent = intentOf(answered);
  const overlap = answered['O1'] as StoredOverlap;
  const { plan: written } = await writePlan(write.transaction, caller.userId, plan.id, {
    fields: {
      status: 'queued',
      level: 'operational',
      style: 'rapid',
      paragraphs: { ...paragraphs, intent: intent.quote ?? intent.proposal ?? paragraphs.intent },
      ...intentFields(intent),
      measures: v.parse(MeasuresAnswerSchema, answered['O5']).measures,
      budgetMinutes: support.budget.minutes,
      budgetCostUsd: support.budget.costUsd ?? null,
      parentPlanId: mission.parentPlanId ?? null,
      supersedesPlanId: overlap.calls.find((call) => call.call === 'supersede')?.planId ?? null,
    },
  });
  ctx.plans.push(written);
  await ctx.bump({ status: 'committed' });
  ctx.outcomes.push({
    kind: 'committed',
    planId: plan.id,
    taskIds: [...created.spikes.values(), ...created.cards.values()],
  });
};
