import { Op } from 'sequelize';
import { NO_VERIFY_LENS } from '../../../shared/validation/Board';
import type { Claim } from '../../../shared/validation/Board';
import type { CardPlan, CommandAnswer, SpikePlan } from '../../../shared/planning/rapid';
import { docsCriteria } from '../../../shared/planning/docs';
import type { DocsAnswer } from '../../../shared/planning/docs';
import type BoardPlan from '../../database/models/BoardPlan';
import Run from '../../database/models/Run';
import type Task from '../../database/models/Task';
import { finishRecorded } from '../board/moves';
import { insertTask, linkPlannedTask, linkRecordedTask } from '../board/tasks';
import { predictedLine, timeBoxLine } from '../board/spike';
import { applyTodoChanges } from '../board/todos';
import type { FinishContext } from './finish';
import type { RanBeforeSpan } from './ranBefore';
import { bulleted, lines } from './paragraphs';
import { CARD_STEPS, clipped } from './steps';

/*
 * What each card a plan commits is made of, and its creation (rapid.ts finishRapid, the rapid
 * sequence's commit, and experimentCommit.ts): the card inputs of a spike, an O9 card and the docs
 * card, and createCard, which writes one card with its dependencies and steps inside the commit's
 * write. `Created` is the card ids made so far, by key.
 */

export interface Created {
  spikes: Map<string, number>;
  cards: Map<string, number>;
  // the docs card O13 asked for, or null for a none answer
  docs: number | null;
  // the cards the caller owns itself, left unassigned
  unassigned: Array<number>;
}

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
  // the reason a card with no lens needs no review (NO_VERIFY_LENS), written on the card
  verifyNoneReason?: string;
  // set on a card whose work ran before the plan committed (O9 ranBefore), read from the run records
  ranBefore?: RanBeforeSpan;
}

const noneReasonOf = (input: CardInput): string => {
  if (input.verifyNoneReason === undefined) {
    throw new Error(`Card "${input.title}" has no lens and no reason it needs none`);
  }
  return input.verifyNoneReason;
};

// A card's lenses as insertTask takes them: the lenses it needs, or NO_VERIFY_LENS with its reason.
const verifyChoice = (
  input: CardInput,
  rest: { baseCommit: string | null },
): {
  baseCommit: string | null;
  verifyLenses: ReadonlyArray<string>;
  verifyNoneReason?: string;
} =>
  input.verifyLenses.length > 0
    ? { ...rest, verifyLenses: input.verifyLenses }
    : {
        ...rest,
        verifyLenses: [NO_VERIFY_LENS],
        verifyNoneReason: noneReasonOf(input),
      };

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
  if (input.ranBefore !== undefined) {
    return createRecordedCard(ctx, plan, input, { span: input.ranBefore, baseCommit });
  }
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
    verifyChoice(input, { baseCommit }),
  );
  if (input.dependsOn.length > 0) await linkPlannedTask(write, task, input.dependsOn);
  ctx.todos.push(...(await applyTodoChanges(write, task.id, { add: [...input.steps] })));
  return task;
};

const idsText = (ids: ReadonlyArray<string>): string => ids.join(', ');

// The session that ended last: the one that finished the card.
const lastSessionOf = (span: RanBeforeSpan, ended: ReadonlyMap<string, Date>): string =>
  [...span.sessionIds].sort(
    (a, b) => (ended.get(b)?.getTime() ?? 0) - (ended.get(a)?.getTime() ?? 0),
  )[0] ??
  span.sessionIds[0] ??
  '';

// A card for work that ran before the plan committed: it opens inProgress at the run records'
// earliest start, as the owner agent in the first session, with no creation line, and no steps (the
// work is done). commitRecorded finishes it once every card exists.
const createRecordedCard = async (
  ctx: FinishContext,
  plan: BoardPlan,
  input: CardInput,
  { span, baseCommit }: { span: RanBeforeSpan; baseCommit: string | null },
): Promise<Task> => {
  const { write, caller } = ctx;
  const [firstSession] = span.sessionIds;
  if (firstSession === undefined) throw new Error('A ranBefore card names no session');
  const own = input.owner === caller.agentId;
  const task = await insertTask(
    write,
    { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId },
    {
      title: clipped(input.title),
      notes: [input.notes, '', `**Owner**: agent #${input.owner}`].join('\n'),
      projectId: plan.projectId,
      planId: plan.id,
      assignedAgentId: own ? null : input.owner,
      exitTest: input.exitTest,
      links: [...input.links],
    },
    {
      ...verifyChoice(input, { baseCommit }),
      opening: {
        at: span.startedAt,
        actor: { kind: 'agent', agentId: input.owner, sessionId: firstSession },
        note: `Recorded at plan commit from the runs of session${span.sessionIds.length === 1 ? '' : 's'} ${idsText(span.sessionIds)}, filed by the planner (agent #${caller.agentId}, session ${caller.sessionId}): the work ran before the plan committed.`,
      },
    },
  );
  if (input.dependsOn.length > 0) await linkRecordedTask(write, task, input.dependsOn);
  return task;
};

// Finishes the recorded cards in dependency order, each at the run records' latest end (see
// createRecordedCard).
export const commitRecorded = async (
  ctx: FinishContext,
  recorded: ReadonlyArray<{
    task: Task;
    owner: number;
    span: RanBeforeSpan;
    claims: Array<Claim> | undefined;
  }>,
): Promise<void> => {
  const { write, caller } = ctx;
  const sessionIds = recorded.flatMap((card) => card.span.sessionIds);
  const runs = await Run.findAll({
    where: { userId: caller.userId, sessionId: { [Op.in]: sessionIds } },
    transaction: write.transaction,
  });
  const ended = new Map<string, Date>();
  for (const run of runs) {
    const end = run.endedAt ?? run.startedAt;
    const known = ended.get(run.sessionId);
    if (known === undefined || end > known) ended.set(run.sessionId, end);
  }
  for (const { task, owner, span, claims } of recorded) {
    await finishRecorded(write, task, {
      actor: { kind: 'agent', agentId: owner, sessionId: lastSessionOf(span, ended) },
      at: span.finishedAt,
      note: `Finished before the plan committed: the last run of session${span.sessionIds.length === 1 ? '' : 's'} ${idsText(span.sessionIds)} ended then. Evidence commit ${span.evidence}.`,
      claims,
    });
  }
};

export const spikeInput = (plan: BoardPlan, spike: SpikePlan): CardInput => ({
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
  verifyNoneReason:
    "A spike's findings are checked by someone other than the spiker, as its notes say",
});

export const cardInput = (
  plan: BoardPlan,
  card: CardPlan,
  {
    criteria,
    created,
    lenses,
    noneReason,
    span,
  }: {
    criteria: ReadonlyArray<string>;
    created: Created;
    lenses: ReadonlyArray<string>;
    noneReason: string | undefined;
    span: RanBeforeSpan | undefined;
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
      span === undefined
        ? null
        : `**Ran before the plan committed**: sessions ${idsText(span.sessionIds)}; evidence commit ${span.evidence}.`,
    ]),
    owner: card.owner,
    exitTest: criteria.join('\n'),
    steps: span === undefined ? CARD_STEPS : [],
    ...(span === undefined ? {} : { ranBefore: span }),
    links: card.touches.map((touch) => touch.path ?? touch.system ?? ''),
    verifyLenses: lenses,
    ...(noneReason === undefined ? {} : { verifyNoneReason: noneReason }),
    dependsOn: [
      ...waits.map((key) => createdId(created.spikes, key, card.key)),
      ...deps.map((dep) => createdId(created.cards, dep.card, card.key)),
    ],
  };
};

// The most links a card holds (shared/validation/Board.ts LinksSchema).
const CARD_LINKS_MAX = 100;

// The docs card (see the header): `cards` are the O9 cards with the card made for each.
export const docsInput = (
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
    ...(lenses.length === 0
      ? { verifyNoneReason: 'No allowed verifier carries the docs lens, so its leader verifies it' }
      : {}),
    dependsOn: cards.map((card) => createdId(created.cards, card.key, 'the docs card')),
  };
};

// The verifier lenses O12 gave the card.
export const lensesOf = (verify: CommandAnswer['verify'], key: string): ReadonlyArray<string> =>
  verify.find((entry) => entry.card === key)?.lenses ?? [];

// The reason O12 gave for a card that needs no review.
export const noReviewReasonOf = (
  verify: CommandAnswer['verify'],
  key: string,
): string | undefined => verify.find((entry) => entry.card === key)?.noneBecause;

// The card made for a spike or card key; a key with none is a commit the checks should have
// refused (shared/planning/rapid.ts commitProblem), and stops it rather than dropping the link.
const createdId = (made: ReadonlyMap<string, number>, key: string, from: string): number => {
  const id = made.get(key);
  if (id === undefined) {
    throw new Error(`Card ${from} waits on ${key}, which the commit did not make`);
  }
  return id;
};
