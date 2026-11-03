import * as v from 'valibot';
import { PlanMeasureSchema, TriggerPathSchema } from '../validation/Board';
import type { TaskCheckInput } from '../validation/Checks';
import type { LeadWake } from '../validation/PlanSession';
import { HardToUndoAnswerSchema, ShortText, Text, UnknownsAnswerSchema } from './answers';

/*
 * The rapid operational questions (.claude/plans/planning-tool-decisions.md, "Rapid operational
 * questions"): the shape plan_answer takes for each of O1 to O12, and the checks that need nothing
 * but the answers (each says why an answer is refused, or null when it passes). The checks that read
 * the board, the owner's messages or the workspace start from these and are in
 * server/modules/planning/checks.ts. Code checks structure, order and references; whether a plan is
 * any good is a reviewer's call.
 */

const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

// A spike's or card's key, which the other answers name it by: a letter, then letters, digits, _ or -.
export const KeySchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(
    /^[A-Za-z][\w-]{0,31}$/u,
    'A key is a letter followed by up to 31 letters, digits, _ or -',
  ),
);

type ListSchema<T extends v.GenericSchema> = v.SchemaWithPipe<
  readonly [
    v.ArraySchema<T, undefined>,
    v.MaxLengthAction<Array<v.InferInput<T>>, number, undefined>,
  ]
>;

const list = <T extends v.GenericSchema>(item: T, max: number): ListSchema<T> =>
  v.pipe(v.array(item), v.maxLength(max));

// The list caps of the rapid answers, named so the tool descriptions say the same numbers.
export const RAPID_CAPS = {
  overlapCalls: 50,
  parkedMarks: 100,
  situationItems: 100,
  carriedIntents: 5,
  measures: 50,
  seams: 50,
  spikes: 30,
  exitQuestions: 10,
  approaches: 5,
  cards: 50,
  cardTouches: 6,
  cardLinks: 50,
  acceptanceChecks: 20,
  supportItems: 50,
  stopRules: 20,
  reviewers: 10,
  triggers: 20,
} as const;

// The longest a spike's time box may be: one week, in minutes.
export const SPIKE_TIME_BOX_MAX = 7 * 24 * 60;

// The most a plan's budget may name, in minutes and in US dollars.
export const BUDGET_MAX = 1_000_000;

// The default leader triggers (the decisions doc, "Execution"): where the plan's commandSignal
// paragraph starts when O12 names none.
export const DEFAULT_TRIGGERS = [
  'A scope question',
  'A deadlock between agents',
  'Finished work',
  'The plan no longer fits',
  'A step or repetition limit is hit',
  'A stop-or-continue call',
];

export const overlapCalls = ['none', 'supersede', 'finishFirst'] as const;
export type OverlapCall = (typeof overlapCalls)[number];

// O1: a call on each similar open plan the hub flagged, by the plan's id.
export const OverlapAnswerSchema = v.strictObject({
  calls: list(
    v.strictObject({
      planId: IdSchema,
      call: v.picklist(overlapCalls),
      why: v.optional(ShortText),
    }),
    RAPID_CAPS.overlapCalls,
  ),
});
export type OverlapAnswer = v.InferOutput<typeof OverlapAnswerSchema>;

// O1 as stored: the calls, and the confirmation card the leader answers when anything was flagged.
export interface StoredOverlap extends OverlapAnswer {
  taskId?: number;
  // who the confirmation card waits on: the agent's lead, or the owner when no seat leads it
  confirmBy?: 'lead' | 'patrick';
  // how the hub woke the lead for the card; none: it waits for a lead's next run
  wake?: LeadWake;
  // stored before wake existed: true when the card waited for a lead's next run
  nextRun?: boolean;
  approved?: boolean;
}

export const parkedMarks = ['fired', 'waiting', 'overtaken'] as const;

// O2: a mark on each parked-ledger entry the hub listed, by the entry's heading.
export const ParkedAnswerSchema = v.strictObject({
  marks: list(
    v.strictObject({ entry: ShortText, mark: v.picklist(parkedMarks) }),
    RAPID_CAPS.parkedMarks,
  ),
});
export type ParkedAnswer = v.InferOutput<typeof ParkedAnswerSchema>;

// O3: what exists today that the work touches, each a path, a table or an endpoint, with a note.
export const SituationAnswerSchema = v.strictObject({
  items: list(
    v.strictObject({
      path: v.optional(TriggerPathSchema),
      table: v.optional(ShortText),
      endpoint: v.optional(ShortText),
      note: Text,
    }),
    RAPID_CAPS.situationItems,
  ),
});
export type SituationAnswer = v.InferOutput<typeof SituationAnswerSchema>;

// O4: who does what and why, the end state, and the parent plan whose intent (and its parent's) is
// carried word for word.
export const MissionAnswerSchema = v.strictObject({
  who: Text,
  what: Text,
  why: Text,
  endState: Text,
  parentPlanId: v.optional(v.nullable(IdSchema)),
  carriedIntent: v.optional(list(Text, RAPID_CAPS.carriedIntents)),
});
export type MissionAnswer = v.InferOutput<typeof MissionAnswerSchema>;

// O5: the measures of effectiveness and performance.
export const MeasuresAnswerSchema = v.strictObject({
  measures: list(PlanMeasureSchema, RAPID_CAPS.measures),
});
export type MeasuresAnswer = v.InferOutput<typeof MeasuresAnswerSchema>;

// O6: each seam the work builds on, proven by a named run, unproven, or not applicable with why; and
// the shared-state line.
export const FoundationAnswerSchema = v.strictObject({
  seams: list(
    v.strictObject({
      seam: ShortText,
      proven: v.optional(Text),
      unproven: v.optional(v.literal(true)),
      notApplicable: v.optional(Text),
    }),
    RAPID_CAPS.seams,
  ),
  sharedState: Text,
});
export type FoundationAnswer = v.InferOutput<typeof FoundationAnswerSchema>;

// O7: one spike per R6 unknown (by its number) and per unproven O6 seam (by its name).
export const SpikesAnswerSchema = v.strictObject({
  spikes: list(
    v.strictObject({
      key: KeySchema,
      covers: v.strictObject({
        unknown: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
        seam: v.optional(ShortText),
      }),
      title: ShortText,
      owner: IdSchema,
      exitQuestions: v.pipe(
        v.array(Text),
        v.minLength(1, 'Name at least one exit question'),
        v.maxLength(RAPID_CAPS.exitQuestions),
      ),
      predicted: Text,
      timeBoxMinutes: v.pipe(
        v.number(),
        v.safeInteger(),
        v.minValue(1),
        v.maxValue(SPIKE_TIME_BOX_MAX),
      ),
      fallback: Text,
    }),
    RAPID_CAPS.spikes,
  ),
});
export type SpikesAnswer = v.InferOutput<typeof SpikesAnswerSchema>;
export type SpikePlan = SpikesAnswer['spikes'][number];

// O8: the approaches with their tradeoffs, the pick and why.
export const ApproachAnswerSchema = v.strictObject({
  approaches: list(
    v.strictObject({ name: ShortText, tradeoffs: v.optional(Text) }),
    RAPID_CAPS.approaches,
  ),
  pick: ShortText,
  why: Text,
});
export type ApproachAnswer = v.InferOutput<typeof ApproachAnswerSchema>;

export const dependencyReasons = ['output', 'sameFiles', 'interface'] as const;

// O9: the cards, each with one owner, one outcome, what it touches, the spikes it waits on, the
// cards it depends on with the reason, and the fired parked entries it takes on.
export const CardsAnswerSchema = v.strictObject({
  cards: list(
    v.strictObject({
      key: KeySchema,
      title: ShortText,
      owner: IdSchema,
      outcome: Text,
      touches: list(
        v.strictObject({ path: v.optional(TriggerPathSchema), system: v.optional(ShortText) }),
        RAPID_CAPS.cardLinks,
      ),
      waitsOn: v.optional(list(KeySchema, RAPID_CAPS.cardLinks)),
      dependsOn: v.optional(
        list(
          v.strictObject({
            card: KeySchema,
            reason: v.picklist(dependencyReasons),
            why: ShortText,
          }),
          RAPID_CAPS.cardLinks,
        ),
      ),
      fromParked: v.optional(list(ShortText, RAPID_CAPS.cardLinks)),
      // the R5 item this card carries out, by its number from 1: the card is high-risk
      hardToUndo: v.optional(IdSchema),
    }),
    RAPID_CAPS.cards,
  ),
});
export type CardsAnswer = v.InferOutput<typeof CardsAnswerSchema>;
export type CardPlan = CardsAnswer['cards'][number];

// One acceptance check: a command the hub runs ({"command"} or a plain string), or a human look
// the owner approves ({"human"}).
const AcceptanceCheckSchema = v.union([
  Text,
  v.strictObject({ command: Text }),
  v.strictObject({ human: Text }),
]);

// O10: the checks that prove each card done, by its key.
export const AcceptanceAnswerSchema = v.strictObject({
  checks: list(
    v.strictObject({
      card: KeySchema,
      checks: v.pipe(v.array(AcceptanceCheckSchema), v.maxLength(RAPID_CAPS.acceptanceChecks)),
    }),
    RAPID_CAPS.cards,
  ),
});
export type AcceptanceAnswer = v.InferOutput<typeof AcceptanceAnswerSchema>;
export type AcceptanceCheck = v.InferOutput<typeof AcceptanceCheckSchema>;

// A check as the card stores it: a plain string is a command.
export const typedCheck = (check: AcceptanceCheck): TaskCheckInput =>
  typeof check === 'string' ? { command: check } : check;

// A check as a plan's text shows it.
export const checkText = (check: AcceptanceCheck): string => {
  const typed = typedCheck(check);
  return 'command' in typed ? `run \`${typed.command}\`` : `look: ${typed.human}`;
};

// O11: the budget, tools, environments (each with how it is made fresh and thrown away) and what is
// out of scope.
export const SupportAnswerSchema = v.strictObject({
  budget: v.strictObject({
    minutes: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(BUDGET_MAX)),
    costUsd: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(BUDGET_MAX))),
  }),
  tools: list(ShortText, RAPID_CAPS.supportItems),
  environments: list(
    v.strictObject({ name: ShortText, createdBy: Text, destroyedBy: Text }),
    RAPID_CAPS.supportItems,
  ),
  outOfScope: list(Text, RAPID_CAPS.supportItems),
});
export type SupportAnswer = v.InferOutput<typeof SupportAnswerSchema>;

// O12: the leader triggers (the defaults when left out), the stop rules, and who reviews. The stop
// rules are quoted from the leader (stopRules), or proposed for the leader to confirm
// (proposedStopRules): exactly one of the two.
export const CommandAnswerSchema = v.strictObject({
  triggers: v.optional(list(ShortText, RAPID_CAPS.triggers)),
  stopRules: v.optional(list(v.strictObject({ quote: Text }), RAPID_CAPS.stopRules)),
  proposedStopRules: v.optional(list(Text, RAPID_CAPS.stopRules)),
  reviewers: list(ShortText, RAPID_CAPS.reviewers),
});
export type CommandAnswer = v.InferOutput<typeof CommandAnswerSchema>;

// One stop rule as stored: the words, and where they came from. A quote carries the stored message
// it was found in, or the uuid of the message the running turn was handed and the CLI has not
// stored yet; a confirmed proposal carries the card the leader answered and which leader it was.
export interface StoredStopRule {
  quote: string;
  messageId?: number;
  messageUuid?: string;
  confirmedBy?: 'lead' | 'patrick';
  taskId?: number;
}

// O12 as stored. A proposal waits for the leader's answer (taskId, confirmBy and wake, as for
// the other waits) with no stopRules until it is confirmed; the confirmation turns the proposed
// words into stopRules, each with its source, and sets approved.
export interface StoredCommand {
  triggers?: Array<string> | undefined;
  reviewers: Array<string>;
  stopRules: Array<StoredStopRule>;
  proposedStopRules?: Array<string>;
  taskId?: number;
  confirmBy?: 'lead' | 'patrick';
  wake?: LeadWake;
  // stored before wake existed: true when the card waited for a lead's next run
  nextRun?: boolean;
  approved?: boolean;
}

const given = (fields: Record<string, unknown>, names: ReadonlyArray<string>): number =>
  names.filter((name) => fields[name] !== undefined).length;

const duplicate = (values: ReadonlyArray<string | number>): string | number | null => {
  const seen = new Set<string | number>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
};

// O1: every flagged plan has exactly one call, no call names a plan that was not flagged, and at
// most one is superseded (a plan records one superseded plan).
export const overlapProblem = (
  answer: OverlapAnswer,
  flagged: ReadonlyArray<number>,
): string | null => {
  const ids = answer.calls.map((call) => call.planId);
  const twice = duplicate(ids);
  if (twice !== null) return `Plan ${twice} has two calls: give each flagged plan one`;
  const extra = ids.find((id) => !flagged.includes(id));
  if (extra !== undefined) return `Plan ${extra} was not flagged: answer only the plans shown`;
  const missing = flagged.filter((id) => !ids.includes(id));
  if (missing.length > 0) {
    return `Every flagged plan needs a call (none, supersede or finishFirst); missing: ${missing.map((id) => `plan ${id}`).join(', ')}`;
  }
  if (answer.calls.filter((call) => call.call === 'supersede').length > 1) {
    return 'A plan supersedes at most one plan: supersede one, and call the others finishFirst or none';
  }
  return null;
};

// O2: every listed entry has exactly one mark, and no mark names an entry that was not listed.
export const parkedProblem = (
  answer: ParkedAnswer,
  listed: ReadonlyArray<string>,
): string | null => {
  const entries = answer.marks.map((mark) => mark.entry);
  const twice = duplicate(entries);
  if (twice !== null) return `"${twice}" is marked twice: mark each entry once`;
  const extra = entries.find((entry) => !listed.includes(entry));
  if (extra !== undefined) {
    return `"${extra}" was not listed: mark only the entries shown, by their heading`;
  }
  const missing = listed.filter((entry) => !entries.includes(entry));
  return missing.length === 0
    ? null
    : `Every listed entry needs a mark (fired, waiting or overtaken); missing: ${missing.map((entry) => `"${entry}"`).join(', ')}`;
};

// O3: at least one item, each exactly one of path, table or endpoint.
export const situationProblem = (answer: SituationAnswer): string | null => {
  if (answer.items.length === 0) {
    return 'Name at least one file, table or endpoint the work touches';
  }
  const bad = answer.items.findIndex((item) => given(item, ['path', 'table', 'endpoint']) !== 1);
  return bad === -1 ? null : `Item ${bad + 1} needs exactly one of path, table or endpoint`;
};

// O4 before the parent is read: a parent needs the intent it carries, and carried intent a parent.
export const missionProblem = (answer: MissionAnswer): string | null => {
  const parent = answer.parentPlanId ?? null;
  const carried = answer.carriedIntent ?? [];
  if (parent === null && carried.length > 0) {
    return 'carriedIntent goes with parentPlanId, the plan whose intent it carries';
  }
  return null;
};

// O5: at least one measure of effectiveness and one of performance.
export const measuresProblem = (answer: MeasuresAnswer): string | null => {
  const kinds = new Set(answer.measures.map((measure) => measure.kind));
  if (!kinds.has('effectiveness')) {
    return 'Name at least one measure of effectiveness: how you will know the goal was hit';
  }
  if (!kinds.has('performance')) {
    return 'Name at least one measure of performance: how you will know the work was done';
  }
  return null;
};

// O6: at least one seam, each named once with exactly one of proven, unproven or notApplicable.
export const foundationProblem = (answer: FoundationAnswer): string | null => {
  if (answer.seams.length === 0) {
    return 'Name at least one seam the work builds on; one with nothing designed under it is notApplicable with the reason';
  }
  const twice = duplicate(answer.seams.map((seam) => seam.seam));
  if (twice !== null) return `Seam "${twice}" is named twice`;
  const bad = answer.seams.find(
    (seam) => given(seam, ['proven', 'unproven', 'notApplicable']) !== 1,
  );
  return bad === undefined
    ? null
    : `Seam "${bad.seam}" needs exactly one of proven (the run that proves it), unproven: true, or notApplicable (why)`;
};

// The O6 seams that are unproven, by name; each needs a spike.
export const unprovenSeams = (foundation: FoundationAnswer | undefined): Array<string> =>
  (foundation?.seams ?? []).filter((seam) => seam.unproven === true).map((seam) => seam.seam);

// Whether O7 is asked: R6 lists an unknown or O6 an unproven seam (sequences.ts O7 `when`).
export const spikesNeeded = (answered: Readonly<Record<string, unknown>>): boolean => {
  const unknowns = v.safeParse(UnknownsAnswerSchema, answered['R6']);
  const foundation = v.safeParse(FoundationAnswerSchema, answered['O6']);
  return (
    (unknowns.success && (unknowns.output.items?.length ?? 0) > 0) ||
    (foundation.success && unprovenSeams(foundation.output).length > 0)
  );
};

// O7: every R6 unknown (1 to `unknowns`) and every unproven seam has a spike, each spike covers one
// that exists, keys are unique, and each exit question is a question.
export const spikesProblem = (
  answer: SpikesAnswer,
  needs: { unknowns: number; seams: ReadonlyArray<string> },
): string | null => {
  const twice = duplicate(answer.spikes.map((spike) => spike.key));
  if (twice !== null) return `Spike key ${twice} is used twice`;
  for (const spike of answer.spikes) {
    if (given(spike.covers, ['unknown', 'seam']) !== 1) {
      return `Spike ${spike.key} needs covers with exactly one of unknown (its number in R6) or seam (its name in O6)`;
    }
    const { unknown, seam } = spike.covers;
    if (unknown !== undefined && unknown > needs.unknowns) {
      return `Spike ${spike.key} covers unknown ${unknown}, and R6 lists ${needs.unknowns}`;
    }
    if (seam !== undefined && !needs.seams.includes(seam)) {
      return `Spike ${spike.key} covers seam "${seam}", which is not an unproven seam in O6`;
    }
    const notQuestion = spike.exitQuestions.find((question) => !question.trim().endsWith('?'));
    if (notQuestion !== undefined) {
      return `Spike ${spike.key}'s exit question "${notQuestion}" is not a question: end it with a question mark`;
    }
  }
  for (let unknown = 1; unknown <= needs.unknowns; unknown += 1) {
    if (!answer.spikes.some((spike) => spike.covers.unknown === unknown)) {
      return `R6 unknown ${unknown} has no spike: every unknown gets one`;
    }
  }
  const uncovered = needs.seams.find((seam) => !answer.spikes.some((s) => s.covers.seam === seam));
  return uncovered === undefined
    ? null
    : `Unproven seam "${uncovered}" has no spike: every unproven seam gets one`;
};

// O8: one approach, or at least two with tradeoffs when something is hard to undo (R5); the pick is
// one of them.
export const approachProblem = (answer: ApproachAnswer, hardToUndo: boolean): string | null => {
  const names = answer.approaches.map((approach) => approach.name);
  if (names.length === 0) return 'Name the approach';
  const twice = duplicate(names);
  if (twice !== null) return `Approach "${twice}" is named twice`;
  if (hardToUndo) {
    if (names.length < 2) {
      return 'R5 names something hard to undo, so weigh at least two approaches, each with its tradeoffs';
    }
    const bare = answer.approaches.find((approach) => approach.tradeoffs === undefined);
    if (bare !== undefined) return `Approach "${bare.name}" needs its tradeoffs`;
  }
  return names.includes(answer.pick)
    ? null
    : `The pick "${answer.pick}" is not one of the approaches named`;
};

// Whether two workspace paths overlap: the same path, or one a folder holding the other.
export const pathsOverlap = (a: string, b: string): boolean => {
  const left = a.replace(/\/+$/u, '');
  const right = b.replace(/\/+$/u, '');
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
};

const pathsOf = (card: CardPlan): Array<string> =>
  card.touches.flatMap((touch) => (touch.path === undefined ? [] : [touch.path]));

// The keys each card reaches by following its dependencies, itself left out unless it loops.
const reachOf = (cards: ReadonlyArray<CardPlan>): Map<string, Set<string>> => {
  const edges = new Map(cards.map((card) => [card.key, (card.dependsOn ?? []).map((d) => d.card)]));
  const reach = new Map<string, Set<string>>();
  for (const card of cards) {
    const seen = new Set<string>();
    const frontier = [...(edges.get(card.key) ?? [])];
    while (frontier.length > 0) {
      const next = frontier.pop();
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      frontier.push(...(edges.get(next) ?? []));
    }
    reach.set(card.key, seen);
  }
  return reach;
};

// The cards in an order where each comes after the cards it depends on (the check refuses loops).
export const dependencyOrder = (cards: ReadonlyArray<CardPlan>): Array<CardPlan> => {
  const placed = new Set<string>();
  const order: Array<CardPlan> = [];
  while (order.length < cards.length) {
    const ready = cards.filter(
      (card) =>
        !placed.has(card.key) && (card.dependsOn ?? []).every((dep) => placed.has(dep.card)),
    );
    if (ready.length === 0) throw new Error('The cards depend on each other in a loop');
    for (const card of ready) {
      placed.add(card.key);
      order.push(card);
    }
  }
  return order;
};

// One O9 card's own problems: its size and areas, and that what it names exists.
interface CardsContext {
  spikeKeys: ReadonlyArray<string>;
  fired: ReadonlyArray<string>;
  // how many things R5 named as hard to undo
  hardToUndo: number;
}

const cardProblem = (
  card: CardPlan,
  keys: ReadonlyArray<string>,
  context: CardsContext,
): string | null => {
  if (card.touches.length === 0) return `Card ${card.key} needs the files or areas it touches`;
  if (card.touches.length > RAPID_CAPS.cardTouches) {
    return `Card ${card.key} touches ${card.touches.length} areas, more than ${RAPID_CAPS.cardTouches}: it is too big, split it`;
  }
  if (card.touches.some((touch) => given(touch, ['path', 'system']) !== 1)) {
    return `Each area card ${card.key} touches needs exactly one of path or system`;
  }
  const deps = (card.dependsOn ?? []).map((dep) => dep.card);
  const depTwice = duplicate(deps);
  if (depTwice !== null) return `Card ${card.key} depends on ${depTwice} twice`;
  if (deps.includes(card.key)) return `Card ${card.key} depends on itself`;
  const unknown = deps.find((dep) => !keys.includes(dep));
  if (unknown !== undefined) {
    return `Card ${card.key} depends on ${unknown}, which is not a card of this answer${context.spikeKeys.includes(unknown) ? ' (a spike goes in waitsOn)' : ''}`;
  }
  const spike = (card.waitsOn ?? []).find((key) => !context.spikeKeys.includes(key));
  if (spike !== undefined) return `Card ${card.key} waits on ${spike}, which is not a spike in O7`;
  const notFired = (card.fromParked ?? []).find((entry) => !context.fired.includes(entry));
  if (notFired !== undefined) {
    return `Card ${card.key} takes on "${notFired}", which is not an entry marked fired in O2`;
  }
  if (card.hardToUndo !== undefined && card.hardToUndo > context.hardToUndo) {
    return context.hardToUndo === 0
      ? `Card ${card.key} names R5 item ${card.hardToUndo}, but R5 names nothing hard to undo`
      : `Card ${card.key} names R5 item ${card.hardToUndo}, but R5 names only ${context.hardToUndo} (numbered from 1)`;
  }
  return null;
};

/*
 * O9: at least one card; keys unique, and none a spike's; each card touches at least one area and
 * no more than RAPID_CAPS.cardTouches (past that it is too big: split it), each area a path or a
 * system; every dependency names a card of this answer, not itself, once; every spike it waits on
 * exists; the dependencies have no loop; every spike blocks at least one card; two cards touching
 * the same path (or one inside the other's folder) depend on each other, directly or through
 * others, or are split; every fired parked entry (O2) is taken on by a card, and a card takes on
 * only fired entries; a card's hardToUndo names an item R5 has.
 */
export const cardsProblem = (answer: CardsAnswer, context: CardsContext): string | null => {
  const { cards } = answer;
  if (cards.length === 0) return 'Name at least one card';
  const keys = cards.map((card) => card.key);
  const twice = duplicate(keys);
  if (twice !== null) return `Card key ${twice} is used twice`;
  const clash = keys.find((key) => context.spikeKeys.includes(key));
  if (clash !== undefined) return `Card key ${clash} is a spike's key: give the card its own`;
  for (const card of cards) {
    const why = cardProblem(card, keys, context);
    if (why !== null) return why;
  }
  const reach = reachOf(cards);
  const looped = keys.find((key) => reach.get(key)?.has(key) === true);
  if (looped !== undefined) {
    return `The dependencies loop through card ${looped}: a card cannot wait on itself`;
  }
  const idle = context.spikeKeys.find((key) => !cards.some((c) => c.waitsOn?.includes(key)));
  if (idle !== undefined) {
    return `Spike ${idle} blocks no card: every spike comes before at least one card that waits on it`;
  }
  for (const [index, card] of cards.entries()) {
    for (const other of cards.slice(index + 1)) {
      const shared = pathsOf(card).find((path) =>
        pathsOf(other).some((otherPath) => pathsOverlap(path, otherPath)),
      );
      const ordered =
        reach.get(card.key)?.has(other.key) === true ||
        reach.get(other.key)?.has(card.key) === true;
      if (shared !== undefined && !ordered) {
        return `Cards ${card.key} and ${other.key} both touch ${shared}: make one depend on the other (reason sameFiles), or split them so they do not share files`;
      }
    }
  }
  const missed = context.fired.find((entry) => !cards.some((c) => c.fromParked?.includes(entry)));
  return missed === undefined
    ? null
    : `The fired parked entry "${missed}" joins the scope: name it in fromParked of the card that takes it on`;
};

// O10: every card of O9 has at least one check, each card named once, and none that is not a card.
export const acceptanceProblem = (
  answer: AcceptanceAnswer,
  cardKeys: ReadonlyArray<string>,
): string | null => {
  const named = answer.checks.map((entry) => entry.card);
  const twice = duplicate(named);
  if (twice !== null) return `Card ${twice} is listed twice: put all its checks in one entry`;
  const extra = named.find((key) => !cardKeys.includes(key));
  if (extra !== undefined) return `${extra} is not a card in O9`;
  const missing = cardKeys.find(
    (key) => (answer.checks.find((entry) => entry.card === key)?.checks.length ?? 0) === 0,
  );
  return missing === undefined
    ? null
    : `Card ${missing} has no acceptance check: name the command, test or measure that proves it done`;
};

// O11: environment names unique (the budget and each environment's lifecycle are the shape).
export const supportProblem = (answer: SupportAnswer): string | null => {
  const twice = duplicate(answer.environments.map((environment) => environment.name));
  return twice === null ? null : `Environment "${twice}" is named twice`;
};

// O12 before the quotes are searched: stop rules quoted, or proposed for the leader to confirm
// (never both, never none), and at least one reviewer.
export const commandProblem = (answer: CommandAnswer): string | null => {
  const quoted = answer.stopRules?.length ?? 0;
  const proposed = answer.proposedStopRules?.length ?? 0;
  // Both fields present is refused even when one is empty: checks.ts routes on which field is
  // present, so a quoted list beside an empty proposal would be filed as a blank proposal.
  if (answer.stopRules !== undefined && answer.proposedStopRules !== undefined) {
    return 'Give stopRules (quoted from the leader) or proposedStopRules (for the leader to confirm), not both';
  }
  if (quoted === 0 && proposed === 0) {
    return 'Name at least one stop rule: quote your lead or the owner in stopRules, or propose them in proposedStopRules for your leader to confirm';
  }
  if (answer.reviewers.length === 0) return 'Name who reviews';
  return null;
};

/*
 * The checks across answers, run again on the answers that stand as the plan commits (server
 * planning/rapid.ts finishRapid), since each was checked against the answers standing when it was
 * given: every unknown and unproven seam has a spike (O7, when it is asked), every dependency and
 * spike wait names a card or spike that exists, every spike blocks a card and every fired parked
 * entry is taken on and every hardToUndo names an R5 item (O9), and every card has an acceptance
 * check (O10). Answers the question whose
 * answer no longer fits and why, or null when the plan may commit.
 */
export const commitProblem = (
  answered: Readonly<Record<string, unknown>>,
): { key: string; why: string } | null => {
  const shaped = <T>(
    key: string,
    schema: v.GenericSchema<unknown, T>,
  ): T | { key: string; why: string } => {
    const result = v.safeParse(schema, answered[key]);
    return result.success ? result.output : { key, why: `${key} has no answer that stands` };
  };
  const failed = (value: unknown): value is { key: string; why: string } =>
    typeof value === 'object' && value !== null && 'why' in value;
  let spikeKeys: Array<string> = [];
  if (spikesNeeded(answered)) {
    const spikes = shaped('O7', SpikesAnswerSchema);
    if (failed(spikes)) return spikes;
    const unknowns = v.safeParse(UnknownsAnswerSchema, answered['R6']);
    const foundation = v.safeParse(FoundationAnswerSchema, answered['O6']);
    const why = spikesProblem(spikes, {
      unknowns: unknowns.success ? (unknowns.output.items?.length ?? 0) : 0,
      seams: unprovenSeams(foundation.success ? foundation.output : undefined),
    });
    if (why !== null) return { key: 'O7', why };
    spikeKeys = spikes.spikes.map((spike) => spike.key);
  }
  const parked = shaped('O2', ParkedAnswerSchema);
  if (failed(parked)) return parked;
  const cards = shaped('O9', CardsAnswerSchema);
  if (failed(cards)) return cards;
  const hard = v.safeParse(HardToUndoAnswerSchema, answered['R5']);
  const cardsWhy = cardsProblem(cards, {
    spikeKeys,
    fired: parked.marks.filter((mark) => mark.mark === 'fired').map((mark) => mark.entry),
    hardToUndo: hard.success ? (hard.output.items?.length ?? 0) : 0,
  });
  if (cardsWhy !== null) return { key: 'O9', why: cardsWhy };
  const acceptance = shaped('O10', AcceptanceAnswerSchema);
  if (failed(acceptance)) return acceptance;
  const acceptanceWhy = acceptanceProblem(
    acceptance,
    cards.cards.map((card) => card.key),
  );
  return acceptanceWhy === null ? null : { key: 'O10', why: acceptanceWhy };
};
