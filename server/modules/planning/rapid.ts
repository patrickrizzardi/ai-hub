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
import type {
  CardPlan,
  CommandAnswer,
  OverlapAnswer,
  SpikePlan,
} from '../../../shared/planning/rapid';
import { DocsAnswerSchema, docsCriteria } from '../../../shared/planning/docs';
import type { DocsAnswer } from '../../../shared/planning/docs';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanParagraphs } from '../../../shared/validation/Board';
import BoardPlan from '../../database/models/BoardPlan';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import { insertPlan, writePlan } from '../board/plans';
import { approveAtReview } from '../board/planApproval';
import { projectTip } from '../board/execution';
import { predictedLine, timeBoxLine } from '../board/spike';
import { insertTask, linkPlannedTask } from '../board/tasks';
import { applyTodoChanges } from '../board/todos';
import type { FinishContext, SessionWrite } from './finish';
import { storedMessageId } from './quotes';
import { DOCS_LENS, docsVerifiers, planTitleOf } from './reads';
import { linkChild } from './lineage';
import { CARD_STEPS, clipped } from './steps';
import { PlanningError } from './errors';

/*
 * The rapid operational sequence's writes (.claude/plans/planning-tool-decisions.md, "Rapid
 * operational questions" and "The plan record"), inside the session's write:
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

interface Created {
  spikes: Map<string, number>;
  cards: Map<string, number>;
  // the docs card O13 asked for, or null for a none answer
  docs: number | null;
  // the cards the caller owns itself, left unassigned
  unassigned: Array<number>;
}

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
        `${entry.card}: ${entry.lenses.length === 0 ? 'its leader verifies it' : entry.lenses.join(', ')}`,
    ),
    'none',
  )}`;
};

export interface CardInput {
  title: string;
  notes: string;
  owner: number;
  // a spike's exit questions; a card's done criteria
  exitTest: string;
  steps: ReadonlyArray<string>;
  dependsOn: ReadonlyArray<number>;
  // the files and systems a card touches (O9), which accept_task checks for changes since filing
  links: ReadonlyArray<string>;
  // the verifier lenses a card needs (O12)
  verifyLenses: ReadonlyArray<string>;
}

// Creates one card of the plan, with its dependencies and steps, stamped with `baseCommit`: the
// commit the project's default branch was on as the plan committed (board/execution.ts), which
// accept_task compares the card's cited paths against.
export const createCard = async (
  ctx: FinishContext,
  plan: BoardPlan,
  input: CardInput,
  baseCommit: string | null,
): Promise<Task> => {
  const { write, caller } = ctx;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const own = input.owner === caller.agentId;
  const task = await insertTask(
    write,
    actor,
    {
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
      exitTest: input.exitTest,
      links: [...input.links],
    },
    { baseCommit, verifyLenses: input.verifyLenses },
  );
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
    predictedLine(spike.predicted),
    timeBoxLine(spike.timeBoxMinutes, spike.fallback),
    'Someone other than the spiker checks the evidence before the findings count. Kept spike code is reviewed like new code: put the tested snippet with its file and commit in the findings.',
  ].join('\n'),
  owner: spike.owner,
  exitTest: spike.exitQuestions.join('\n'),
  steps: spike.exitQuestions.map((question) => `Answer: ${question}`),
  dependsOn: [],
  links: [],
  verifyLenses: [],
});

const cardInput = (
  plan: BoardPlan,
  card: CardPlan,
  {
    criteria,
    created,
    lenses,
  }: { criteria: ReadonlyArray<string>; created: Created; lenses: ReadonlyArray<string> },
): CardInput => {
  const deps = card.dependsOn ?? [];
  const waits = card.waitsOn ?? [];
  return {
    title: card.title,
    notes: lines([
      `Card ${card.key} of plan #${plan.id} "${plan.title}".`,
      '',
      `**Outcome**: ${card.outcome}`,
      `**Touches**: ${card.touches.map((touch) => `${touch.path ?? touch.system ?? ''}${touch.new === true ? ' (new)' : ''}`).join(', ')}`,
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
    exitTest: criteria.join('\n'),
    steps: CARD_STEPS,
    links: card.touches.map((touch) => touch.path ?? touch.system ?? ''),
    verifyLenses: lenses,
    dependsOn: [
      ...waits.map((key) => createdId(created.spikes, key, card.key)),
      ...deps.map((dep) => createdId(created.cards, dep.card, card.key)),
    ],
  };
};

// The most links a card holds (shared/validation/Board.ts LinksSchema).
const CARD_LINKS_MAX = 100;

// The docs card (see the header): `cards` are the O9 cards with the card made for each.
const docsInput = (
  plan: BoardPlan,
  answer: DocsAnswer,
  {
    cards,
    created,
    lenses,
  }: { cards: ReadonlyArray<CardPlan>; created: Created; lenses: ReadonlyArray<string> },
): CardInput => {
  const docs = answer.docs ?? [];
  // the commit's checks refuse docs with no owner (shared/planning/docs.ts docsProblem)
  if (answer.owner === undefined) throw new Error('The docs card has no owner');
  const touched = cards.flatMap((card) =>
    card.touches.flatMap((touch) => (touch.path === undefined ? [] : [touch.path])),
  );
  const all = [...new Set([...docs.map((doc) => doc.path), ...touched])];
  const links = all.slice(0, CARD_LINKS_MAX);
  return {
    title: `Docs: fix what plan #${plan.id} made false or missing`,
    notes: lines([
      `The docs card of plan #${plan.id} "${plan.title}": the plan leaves its docs true. Edit what the plan made false or missing in these docs, and nothing else: no essays, no tidying of docs the plan did not touch.`,
      '',
      `**Docs**:\n${bulleted(
        docs.map((doc) => `${doc.path} (${doc.change}): ${doc.why}`),
        '',
      )}`,
      'The hub queues this card once every card it waits on reaches the dependency gate.',
      `**Depends on** (output: the docs describe what they built):\n${bulleted(
        cards.map((card) => `${card.key} (card #${created.cards.get(card.key) ?? '?'})`),
        '',
      )}`,
      all.length > links.length
        ? `**Links**: the docs and the first ${links.length - docs.length} of the ${all.length - docs.length} paths the cards touch; each card's own links hold the rest.`
        : null,
      lenses.length === 0
        ? 'No allowed verifier carries the docs lens, so its leader verifies it.'
        : null,
    ]),
    owner: answer.owner,
    exitTest: docsCriteria(docs).join('\n'),
    steps: CARD_STEPS,
    links,
    verifyLenses: lenses,
    dependsOn: cards.map((card) => createdId(created.cards, card.key, 'the docs card')),
  };
};

// The verifier lenses O12 gave the card.
const lensesOf = (verify: CommandAnswer['verify'], key: string): ReadonlyArray<string> =>
  verify.find((entry) => entry.card === key)?.lenses ?? [];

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
  spikePlans: ReadonlyArray<SpikePlan>,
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
  for (const card of dependencyOrder(cards)) {
    const criteria = checks.find((entry) => entry.card === card.key)?.checks ?? [];
    const task = await createCard(
      ctx,
      plan,
      cardInput(plan, card, { criteria, created, lenses: lensesOf(verify, card.key) }),
      baseCommit,
    );
    created.cards.set(card.key, task.id);
    if (card.owner === caller.agentId) created.unassigned.push(task.id);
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
  const spikePlans = v.parse(SpikesAnswerSchema, plannerAnswer(answered['O7'])).spikes;
  const created = await createCards(ctx, plan, answered, spikePlans);
  const mission = v.parse(MissionAnswerSchema, plannerAnswer(answered['O4']));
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
  const { plan: written } = await writePlan(write.transaction, caller.userId, plan.id, {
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
      supersedesPlanId: overlap.calls.find((call) => call.call === 'supersede')?.planId ?? null,
    },
  });
  ctx.plans.push(written);
  if (session.parentPlanId !== null && session.lineKey !== null) {
    const parent = await linkChild(ctx, session.parentPlanId, session.lineKey, plan.id);
    if (parent !== null) ctx.plans.push(parent);
  }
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
