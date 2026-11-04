import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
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
  checkText,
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
  typedCheck,
} from '../../../shared/planning/rapid';
import type {
  AcceptanceCheck,
  CardPlan,
  CommandAnswer,
  OverlapAnswer,
  SpikePlan,
  StoredCommand,
  StoredOverlap,
} from '../../../shared/planning/rapid';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanParagraphs } from '../../../shared/validation/Board';
import type { TaskCheckInput } from '../../../shared/validation/Checks';
import type { LeadWake, PlanOutcome } from '../../../shared/validation/PlanSession';
import BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import { setPlannedChecks } from '../board/checks';
import { fileForLead, fileForOwner } from '../board/moves';
import { insertPlan, writePlan } from '../board/plans';
import { insertTask, linkPlannedTask } from '../board/tasks';
import { applyTodoChanges } from '../board/todos';
import { watchInWrite } from '../board/watches';
import type { FinishContext, SessionWrite } from './finish';
import { storedMessageId } from './quotes';
import { leadsOf, planTitleOf } from './reads';
import { CARD_STEPS, clipped } from './steps';
import { startLead, wakeLeads } from './wake';
import type { Filing } from './wake';

/*
 * The rapid operational sequence's writes (.claude/plans/planning-tool-decisions.md, "Rapid
 * operational questions" and "The plan record"), inside the session's write:
 *  - O1 (recordOverlap) creates the plan row the first time it is answered (title from R2, the
 *    caller's project, operational and rapid, the intent from R3 as quoted or approved, the mission
 *    from R2, and the plan a supersede call names), or sets that link on a later answer. When
 *    anything was flagged, the calls go on a card for the caller's lead to confirm, blocked on lead
 *    (board/moves.ts fileForLead), or on the owner through the approval flow when no seat leads the
 *    caller, and the session waits (sessions.ts settle takes the answer in). The calls are the card's
 *    blocked reason, written by the hub from the stored answer. The lead is woken (wakeLeads): every
 *    running session of a lead, and the run that dispatched the caller when it is a lead's, watches
 *    the card; with none running, the nearest lead's latest session in the project does and is
 *    resumed by the filing's wake, and a lead with no session there is started one after the write
 *    (startLead). The stored answer says which (wake).
 *  - O12's proposed stop rules (recordCommand) go to the leader the same way as O1's calls: a card
 *    blocked on the caller's lead, who is woken the same way, or on the owner through the approval flow when no
 *    seat leads the caller, and the session waits. The confirmed proposal becomes the stop rules,
 *    each recording the leader who confirmed it and the card (confirmedCommand).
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
 *    agent cannot hand itself work, and a plan's own confirmations cover its intent, overlap and
 *    stop rules, not who does the work; the reply names those cards, and the owner or the
 *    caller's lead assigns them), with its acceptance checks (board/checks.ts setPlannedChecks: the
 *    rows the hub runs and the worker cannot edit, and the exitTest the hub renders from them; a
 *    spike's exitTest is its exit questions, with no checks) and its high-risk mark when it carries
 *    out an R5 item (O9 hardToUndo),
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

// The plan record's intent fields, from R3: quoted with its message, or approved. A quote found in
// the message the running turn started with has no stored row yet, so the link is left empty then
// and filled once the CLI has stored it: here if it already has, else when the turn ends
// (lookups.ts linkIntentMessages).
const intentFieldsOf = async (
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

// How the notes of a card a session files for confirmation open, for whoever reads the card. The
// hub records which session filed a card in tasks.planSessionId, never from these words.
const filedNotes = (sessionId: number): string => `Planning session ${sessionId}`;

const confirmNotes = (sessionId: number, plan: BoardPlan, by: 'lead' | 'patrick'): string =>
  [
    `${filedNotes(sessionId)}, writing plan #${plan.id} "${plan.title}", found open plans that look like it and made calls on them. The calls are this card's blocked reason, which the hub wrote from the answer the session stored; what you confirm is that stored answer, whatever these notes say.`,
    '',
    by === 'lead'
      ? 'To confirm the calls, move this card to inProgress. To reject them, move it anywhere else with a reason: the agent answers the overlap question again with your reason, and the hub ends the card cancelled.'
      : 'Approve to confirm the calls. Reject with a note to send the agent back to answer the overlap question again; the note reaches the agent. Any other move withdraws the question, and the agent answers it again.',
  ].join('\n');

// Files `filing` for the caller's leader and makes the session wait: on a card blocked on lead,
// whose lead is woken (wakeLeads), or on the owner through the approval flow when no seat leads
// the caller, which starts no run. Answers who confirms and how the lead was woken (null for the
// owner).
const fileForLeader = async (
  ctx: SessionWrite,
  filing: Filing,
): Promise<{ taskId: number; confirmBy: 'lead' | 'patrick'; wake?: LeadWake }> => {
  const { write, caller } = ctx;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const leads = await leadsOf(caller.userId, caller.agentId);
  const confirmBy = leads.length === 0 ? 'patrick' : 'lead';
  const task = await insertTask(
    write,
    actor,
    {
      title: clipped(filing.title),
      notes: filing.notes(confirmBy),
      projectId: filing.plan?.projectId ?? (await runProject(ctx)),
      ...(filing.plan === null ? {} : { planId: filing.plan.id }),
    },
    { planSessionId: ctx.session.id },
  );
  await ctx.bump({ status: 'awaiting' });
  if (confirmBy === 'patrick') {
    await fileForOwner(write, actor, task, filing.reason);
    ctx.outcomes.push({
      kind: 'awaiting',
      on: filing.on,
      taskId: task.id,
      by: confirmBy,
      wake: null,
    });
    return { taskId: task.id, confirmBy };
  }
  await fileForLead(write, actor, task, filing.reason);
  await watchInWrite(write.transaction, caller.userId, caller.sessionId, {
    kind: 'task',
    id: task.id,
  });
  const woken = await wakeLeads(write, caller, leads, { id: task.id, projectId: task.projectId });
  // a start that fails after the commit amends what the caller is told
  const told: Extract<PlanOutcome, { kind: 'awaiting' }> = {
    kind: 'awaiting',
    on: filing.on,
    taskId: task.id,
    by: confirmBy,
    wake: woken.wake,
  };
  ctx.outcomes.push(told);
  if (woken.wake === 'started') {
    ctx.afterWrite.push(async () =>
      startLead(ctx, filing, { ...woken, card: { id: task.id, title: task.title } }, told),
    );
  }
  return { taskId: task.id, confirmBy, wake: woken.wake };
};

// Files the overlap calls for confirmation (fileForLeader).
const fileConfirmation = async (
  ctx: SessionWrite,
  plan: BoardPlan,
  answer: OverlapAnswer,
): Promise<{ taskId: number; confirmBy: 'lead' | 'patrick'; wake?: LeadWake }> =>
  fileForLeader(ctx, {
    on: 'overlap',
    title: `Confirm overlap calls: ${plan.title}`,
    notes: (by) => confirmNotes(ctx.session.id, plan, by),
    reason: callsText(answer),
    plan,
  });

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

// The proposed stop rules as the hub writes them into the card's blocked reason, from the stored
// answer: the text the leader confirms, which the planner cannot edit (as callsText).
const stopRulesText = (rules: ReadonlyArray<string>): string =>
  ['Confirm or reject these proposed stop rules:', ...rules.map((rule) => `- ${rule}`)].join('\n');

const commandNotes = (sessionId: number, plan: BoardPlan | null, by: 'lead' | 'patrick'): string =>
  [
    `${filedNotes(sessionId)}${plan === null ? '' : `, writing plan #${plan.id} "${plan.title}"`}, proposes stop rules for its plan and waits on your answer. The rules are this card's blocked reason, which the hub wrote from the answer the session stored; what you confirm is that stored answer, whatever these notes say. Stop rules are set by the leader, so a confirmed proposal becomes the plan's stop rules with you recorded as their source.`,
    '',
    by === 'lead'
      ? 'To confirm the stop rules, move this card to inProgress. To reject them, move it anywhere else with a reason: the agent answers the stop rules again with your reason, and the hub ends the card cancelled.'
      : 'Approve to confirm the stop rules. Reject with a note to send the agent back to answer the stop rules again; the note reaches the agent. Any other move withdraws the question, and the agent answers it again.',
  ].join('\n');

// O12 with proposed stop rules: files them for the caller's leader, who confirms them (sessions.ts
// settle then turns them into the stop rules, confirmedCommand), and stores the answer with the card.
// Quoted stop rules were found by the check and are stored as they came.
export const recordCommand = async (
  ctx: SessionWrite,
  answer: CommandAnswer,
): Promise<StoredCommand> => {
  const proposed = answer.proposedStopRules ?? [];
  const { stopRules: _quoted, proposedStopRules: _proposed, ...rest } = answer;
  const plan =
    ctx.session.planId === null
      ? null
      : await BoardPlan.findOne({
          where: { id: ctx.session.planId, userId: ctx.caller.userId },
          transaction: ctx.write.transaction,
        });
  const filed = await fileForLeader(ctx, {
    on: 'command',
    title: `Confirm stop rules: ${plan?.title ?? `planning session ${ctx.session.id}`}`,
    notes: (by) => commandNotes(ctx.session.id, plan, by),
    reason: stopRulesText(proposed),
    plan,
  });
  return { ...rest, stopRules: [], proposedStopRules: proposed, ...filed };
};

// The leader's confirmation of proposed stop rules: the proposed words become the stop rules, each
// recording who confirmed it and on which card.
export const confirmedCommand = (stored: StoredCommand, by: 'lead' | 'patrick'): StoredCommand => ({
  ...stored,
  stopRules: (stored.proposedStopRules ?? []).map((quote) => ({
    quote,
    confirmedBy: by,
    ...(stored.taskId === undefined ? {} : { taskId: stored.taskId }),
  })),
  approved: true,
});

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
  // the cards the caller owns itself, left unassigned
  unassigned: Array<number>;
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
          ...(card.hardToUndo === undefined
            ? []
            : [`  high-risk: carries out R5 item ${card.hardToUndo}`]),
          `  done when: ${acceptance.map(checkText).join('; ')}`,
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
      command.stopRules.map((rule) =>
        rule.confirmedBy === undefined
          ? rule.quote
          : `${rule.quote} (proposed by the planner, confirmed by ${rule.confirmedBy === 'lead' ? 'its lead' : 'the owner'}${rule.taskId === undefined ? '' : ` on card #${rule.taskId}`})`,
      ),
      '',
    )}`,
    `**Reviewers**: ${command.reviewers.join(', ')}`,
  ].join('\n\n');
};

interface CardInput {
  title: string;
  notes: string;
  owner: number;
  // a spike's exit questions; a card's exitTest is the hub's rendering of its checks instead
  exitTest: string | null;
  steps: ReadonlyArray<string>;
  dependsOn: ReadonlyArray<number>;
  // a card's acceptance checks and why it is high-risk (null: it is not); none for a spike
  planned: { checks: ReadonlyArray<TaskCheckInput>; highRiskReason: string | null } | null;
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
        ? `**Owner**: agent #${input.owner}, the planner; unassigned, since only a lead assigns a card and only to an agent it leads: the owner or the planner's lead assigns it before it can be started`
        : `**Owner**: agent #${input.owner}`,
    ].join('\n'),
    status: input.dependsOn.length === 0 ? 'queued' : 'backlog',
    projectId: plan.projectId,
    planId: plan.id,
    assignedAgentId: own ? null : input.owner,
    ...(input.exitTest === null ? {} : { exitTest: input.exitTest }),
  });
  if (input.planned !== null) await setPlannedChecks(write, actor, task, input.planned);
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
  planned: null,
});

// Why a card is high-risk: the R5 item it carries out, in R5's words.
const riskOf = (answered: Answered, card: CardPlan): string | null => {
  if (card.hardToUndo === undefined) return null;
  const item = v.parse(HardToUndoAnswerSchema, answered['R5']).items?.[card.hardToUndo - 1];
  return `Carries out R5 item ${card.hardToUndo}, hard to undo${item === undefined ? '' : `: ${item.what} (${item.kind})`}`;
};

const cardInput = (
  plan: BoardPlan,
  card: CardPlan,
  {
    acceptance,
    created,
    highRiskReason,
  }: {
    acceptance: ReadonlyArray<AcceptanceCheck>;
    created: Created;
    highRiskReason: string | null;
  },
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
    ]),
    owner: card.owner,
    exitTest: null,
    planned: { checks: acceptance.map(typedCheck), highRiskReason },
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
  const created: Created = { spikes: new Map(), cards: new Map(), unassigned: [] };
  for (const spike of spikePlans) {
    const task = await createCard(ctx, plan, spikeInput(plan, spike));
    created.spikes.set(spike.key, task.id);
    if (spike.owner === caller.agentId) created.unassigned.push(task.id);
  }
  for (const card of dependencyOrder(cards)) {
    const acceptance = checks.find((entry) => entry.card === card.key)?.checks ?? [];
    const task = await createCard(
      ctx,
      plan,
      cardInput(plan, card, { acceptance, created, highRiskReason: riskOf(answered, card) }),
    );
    created.cards.set(card.key, task.id);
    if (card.owner === caller.agentId) created.unassigned.push(task.id);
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
      ...(await intentFieldsOf(caller.userId, intent, write.transaction)),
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
    unassigned: created.unassigned,
  });
};
