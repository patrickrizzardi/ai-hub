import * as v from 'valibot';
import {
  ClaimsSchema,
  IntentReadingTextSchema,
  IntentUnsureSchema,
  PlanMeasureSchema,
  TriggerPathSchema,
} from '../validation/Board';
import { splitCitation } from '../validation/Citation';
import {
  SentenceText,
  ShortText,
  StoredHardToUndoSchema,
  NewPathSchema,
  Text,
  UnknownsAnswerSchema,
} from './answers';
import { newPathsProblem, touchesProblem } from './checks';
import { DocsAnswerSchema, docsProblem } from './docs';
import { CitedSchema } from './brainstorm';
import { APPROACHES_MAX, ownerNotesOf, plannerAnswer } from './checkpoint';
import { duplicate, given } from './listChecks';
import { claimsProblem, ranBeforeKeysOf, ranBeforeProblem, RanBeforeSchema } from './ranBefore';
import { spikesProblem, unprovenSeams } from './spikes';

export { ranBeforeKeysOf, spikesProblem, unprovenSeams };

/*
 * The rapid operational questions: the shape plan_answer takes for each of O1 to O12 (O13's is in docs.ts), and the checks that need nothing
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

export const list = <T extends v.GenericSchema>(item: T, max: number): ListSchema<T> =>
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
  approaches: APPROACHES_MAX,
  cards: 50,
  cardTouches: 6,
  cardLinks: 50,
  acceptanceChecks: 20,
  supportItems: 50,
  cardLenses: 10,
} as const;

// The longest a spike's time box may be: one week, in minutes.
export const SPIKE_TIME_BOX_MAX = 7 * 24 * 60;

export const overlapCalls = ['none', 'supersede', 'finishFirst'] as const;
export type OverlapCall = (typeof overlapCalls)[number];

// O1: a call on each similar open plan the hub flagged, by the plan's id. The calls stand as the
// planner's and are written into the plan's situation paragraph; nobody confirms them.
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

export const parkedMarks = ['fired', 'waiting', 'overtaken'] as const;

// O2: a mark on each parked board card the hub listed, by the entry as listed (card number, title).
export const ParkedAnswerSchema = v.strictObject({
  marks: list(
    v.strictObject({ entry: ShortText, mark: v.picklist(parkedMarks) }),
    RAPID_CAPS.parkedMarks,
  ),
});
export type ParkedAnswer = v.InferOutput<typeof ParkedAnswerSchema>;

// O3: what exists today that the work touches, each a path (or one the plan will create, marked
// new), a table or an endpoint, with a note.
export const SituationAnswerSchema = v.strictObject({
  items: list(
    v.strictObject({
      path: v.optional(TriggerPathSchema),
      new: NewPathSchema,
      table: v.optional(ShortText),
      endpoint: v.optional(ShortText),
      note: Text,
    }),
    RAPID_CAPS.situationItems,
  ),
});
export type SituationAnswer = v.InferOutput<typeof SituationAnswerSchema>;

// O4: who does what and why, the end state, the planner's reading of the owner's intent and what it
// is unsure of (kept apart from the intent itself: boardPlans.intentReading), and the parent plan
// whose intent (and its parent's) is carried word for word.
export const MissionAnswerSchema = v.strictObject({
  who: Text,
  what: Text,
  why: Text,
  endState: Text,
  reading: IntentReadingTextSchema,
  unsure: IntentUnsureSchema,
  parentPlanId: v.optional(v.nullable(IdSchema)),
  lineKey: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(32)))),
  noParentReason: v.optional(v.nullable(Text)),
  carriedIntent: v.optional(list(Text, RAPID_CAPS.carriedIntents)),
});
export type MissionAnswer = v.InferOutput<typeof MissionAnswerSchema>;

// O5: the measures of effectiveness and performance, each with the owner's B3 words it rests on.
export const MeasuresAnswerSchema = v.strictObject({
  measures: list(
    v.strictObject({ ...PlanMeasureSchema.entries, owner: v.optional(CitedSchema) }),
    RAPID_CAPS.measures,
  ),
});
export type MeasuresAnswer = v.InferOutput<typeof MeasuresAnswerSchema>;

// O6: each seam the work builds on, proven by a named run, unproven, or not applicable with why; and
// the shared-state line.
export const FoundationAnswerSchema = v.strictObject({
  seams: list(
    v.strictObject({
      seam: SentenceText,
      proven: v.optional(Text),
      unproven: v.optional(v.literal(true)),
      notApplicable: v.optional(Text),
    }),
    RAPID_CAPS.seams,
  ),
  sharedState: Text,
});
export type FoundationAnswer = v.InferOutput<typeof FoundationAnswerSchema>;

const UnknownNumber = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

// O7: one spike per R6 unknown (by its number) and per unproven O6 seam (by its name), or the unknown
// or seam cut with why; and the spikes the owner asked for at the unknowns and spikes check.
export const SpikesAnswerSchema = v.strictObject({
  spikes: list(
    v.strictObject({
      key: KeySchema,
      covers: v.strictObject({
        unknown: v.optional(UnknownNumber),
        seam: v.optional(SentenceText),
        owner: v.optional(Text),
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
  cut: v.optional(
    list(
      v.strictObject({
        unknown: v.optional(UnknownNumber),
        seam: v.optional(SentenceText),
        why: Text,
      }),
      RAPID_CAPS.spikes,
    ),
  ),
});
export type SpikesAnswer = v.InferOutput<typeof SpikesAnswerSchema>;
export type SpikePlan = SpikesAnswer['spikes'][number];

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
        v.strictObject({
          path: v.optional(TriggerPathSchema),
          new: NewPathSchema,
          system: v.optional(ShortText),
        }),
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
      // the R5 item this card carries out, by its number from 1
      hardToUndo: v.optional(IdSchema),
      // work that finished before the plan committed (ranBefore.ts)
      ranBefore: v.optional(RanBeforeSchema),
    }),
    RAPID_CAPS.cards,
  ),
});
export type CardsAnswer = v.InferOutput<typeof CardsAnswerSchema>;
export type CardPlan = CardsAnswer['cards'][number];

// O10: the done criteria of each card, by its key: plain text that the card's leader and whoever
// fixes it check by reading and running them. The hub runs nothing.
export const AcceptanceAnswerSchema = v.strictObject({
  checks: list(
    v.strictObject({
      card: KeySchema,
      checks: v.pipe(v.array(Text), v.maxLength(RAPID_CAPS.acceptanceChecks)),
      // a ranBefore card's claims, one per done criterion (ranBefore.ts)
      claims: v.optional(ClaimsSchema),
    }),
    RAPID_CAPS.cards,
  ),
});
export type AcceptanceAnswer = v.InferOutput<typeof AcceptanceAnswerSchema>;

// O11: the tools, the environments (each with how it is made fresh and thrown away) and what is out
// of scope.
export const SupportAnswerSchema = v.strictObject({
  tools: list(ShortText, RAPID_CAPS.supportItems),
  environments: list(
    v.strictObject({ name: ShortText, createdBy: Text, destroyedBy: Text }),
    RAPID_CAPS.supportItems,
  ),
  outOfScope: list(Text, RAPID_CAPS.supportItems),
  // the owner's own words from B4 and B5, copied exactly (brainstorm.ts citeProblem)
  ownerOutOfScope: v.optional(CitedSchema),
  ownerConstraints: v.optional(CitedSchema),
});
export type SupportAnswer = v.InferOutput<typeof SupportAnswerSchema>;

// O12: the verifier lenses each card of O9 needs, by its key; an empty list leaves the card to its
// leader. The lenses offered are those of the verifier agents the plan or the org allows, which the
// hub shows with the question.
export const CommandAnswerSchema = v.strictObject({
  verify: list(
    v.strictObject({
      card: KeySchema,
      lenses: v.pipe(v.array(ShortText), v.maxLength(RAPID_CAPS.cardLenses)),
      noneBecause: v.optional(ShortText),
    }),
    RAPID_CAPS.cards,
  ),
});
export type CommandAnswer = v.InferOutput<typeof CommandAnswerSchema>;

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
    return `"${extra}" was not listed: mark only the entries shown, as listed (card number and title)`;
  }
  const missing = listed.filter((entry) => !entries.includes(entry));
  return missing.length === 0
    ? null
    : `Every listed entry needs a mark (fired, waiting or overtaken); missing: ${missing.map((entry) => `"${entry}"`).join(', ')}`;
};

// O3: at least one item (a new path counts), each exactly one of path, table or endpoint.
export const situationProblem = (answer: SituationAnswer): string | null => {
  if (answer.items.length === 0) {
    return 'Name at least one file, table or endpoint the work touches (a path the plan creates is marked new: true)';
  }
  const bad = answer.items.findIndex((item) => given(item, ['path', 'table', 'endpoint']) !== 1);
  if (bad !== -1) return `Item ${bad + 1} needs exactly one of path, table or endpoint`;
  return newPathsProblem(answer.items, 'Item');
};

// O4 before the parent is read: each unsure item is a question, and a parent needs the intent it
// carries, and carried intent a parent.
export const missionProblem = (answer: MissionAnswer): string | null => {
  const statement = answer.unsure.findIndex((item) => !item.endsWith('?'));
  if (statement !== -1) {
    return `unsure item ${statement + 1} is not a question: write each as a question the owner could answer, ending in ?`;
  }
  const parent = answer.parentPlanId ?? null;
  const line = answer.lineKey ?? null;
  const none = answer.noParentReason ?? null;
  const carried = answer.carriedIntent ?? [];
  if (parent === null && carried.length > 0) {
    return 'carriedIntent goes with parentPlanId, the plan whose intent it carries';
  }
  if (parent !== null && none !== null) {
    return 'Either the plan belongs under a strategic plan (parentPlanId and lineKey) or it belongs under none (noParentReason): send one, not both';
  }
  if (parent !== null && line === null) {
    return "parentPlanId goes with lineKey, the line of effort of that strategic plan this plan is planned on (the strategic plan's S7 names its lines)";
  }
  if (parent === null && line !== null) {
    return 'lineKey goes with parentPlanId, the strategic plan whose line this plan is planned on';
  }
  if (parent === null && none === null) {
    return 'Answer whether this plan belongs under a strategic plan: send parentPlanId with lineKey and carriedIntent when it does, or noParentReason (one sentence on why no strategic plan has this work as one of its lines) when it belongs under none';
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

// Whether two workspace paths overlap: the same path, or one a folder holding the other.
export const pathsOverlap = (a: string, b: string): boolean => {
  const left = a.replace(/\/+$/u, '');
  const right = b.replace(/\/+$/u, '');
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
};

// The files a card touches, a line range on a citation dropped: cards sharing a file share it.
const pathsOf = (card: CardPlan): Array<string> =>
  card.touches.flatMap((touch) =>
    touch.path === undefined ? [] : [splitCitation(touch.path).path],
  );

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
  const touched = touchesProblem(card.key, card.touches);
  if (touched !== null) return touched;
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
  const ranBeforeWhy = ranBeforeProblem(cards);
  if (ranBeforeWhy !== null) return ranBeforeWhy;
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

// O10: every card of O9 has at least one check, each card named once, and none that is not a card;
// a ranBefore card (`ranBeforeKeys`) carries claims and no other card does (ranBefore.ts).
export const acceptanceProblem = (
  answer: AcceptanceAnswer,
  cardKeys: ReadonlyArray<string>,
  ranBeforeKeys: ReadonlyArray<string> = [],
): string | null => {
  const named = answer.checks.map((entry) => entry.card);
  const twice = duplicate(named);
  if (twice !== null) return `Card ${twice} is listed twice: put all its checks in one entry`;
  const extra = named.find((key) => !cardKeys.includes(key));
  if (extra !== undefined) return `${extra} is not a card in O9`;
  const missing = cardKeys.find(
    (key) => (answer.checks.find((entry) => entry.card === key)?.checks.length ?? 0) === 0,
  );
  if (missing !== undefined) {
    return `Card ${missing} has no done criterion: name what proves it done`;
  }
  return claimsProblem(answer.checks, ranBeforeKeys);
};

// O11: environment names unique (each environment's lifecycle is the shape).
export const supportProblem = (answer: SupportAnswer): string | null => {
  const twice = duplicate(answer.environments.map((environment) => environment.name));
  return twice === null ? null : `Environment "${twice}" is named twice`;
};

const PICK_LENSES =
  'Pick the lenses whose standard applies to what the card changes; only a card with nothing to review (a fact-finding job, a measurement) takes an empty list, with noneBecause saying why';

// O12: every card of O9 named once and none that is not a card, each lens one the hub offered and
// none twice on a card.
export const commandProblem = (
  answer: CommandAnswer,
  cardKeys: ReadonlyArray<string>,
  offered: ReadonlyArray<string>,
): string | null => {
  const named = answer.verify.map((entry) => entry.card);
  const twice = duplicate(named);
  if (twice !== null) return `Card ${twice} is listed twice: put all its lenses in one entry`;
  const extra = named.find((key) => !cardKeys.includes(key));
  if (extra !== undefined) return `${extra} is not a card in O9`;
  const missing = cardKeys.find((key) => !named.includes(key));
  if (missing !== undefined) {
    return `Card ${missing} is not listed: name it with the lenses it needs, or an empty list with noneBecause`;
  }
  for (const entry of answer.verify) {
    if (entry.lenses.length === 0 && (entry.noneBecause ?? '').trim() === '') {
      return `Card ${entry.card} has no lens and no noneBecause. ${PICK_LENSES}${offered.length === 0 ? ' (none are offered)' : `; pick from ${offered.join(', ')}`}`;
    }
    if (entry.lenses.length > 0 && entry.noneBecause !== undefined) {
      return `Card ${entry.card} names lenses and a noneBecause: noneBecause goes only with an empty lens list`;
    }
    const again = duplicate(entry.lenses);
    if (again !== null) return `Card ${entry.card} names the lens ${again} twice`;
    const unknown = entry.lenses.find((lens) => !offered.includes(lens));
    if (unknown !== undefined) {
      return offered.length === 0
        ? `No verifier lens is offered (no allowed verifier carries one), so card ${entry.card} takes an empty list with noneBecause`
        : `${unknown} is not an offered lens; pick from ${offered.join(', ')}`;
    }
  }
  return null;
};

/*
 * The checks across answers, run again on the answers that stand as the plan commits (server
 * planning/rapid.ts finishRapid), since each was checked against the answers standing when it was
 * given: every unknown and unproven seam has a spike (O7, when it is asked), every dependency and
 * spike wait names a card or spike that exists, every spike blocks a card and every fired parked
 * entry is taken on and every hardToUndo names an R5 item (O9), every card has a done criterion
 * (O10), every card is listed in O12 (whose lenses were checked against the offer when it was
 * given), and O13 names docs with an owner or none with a reason. Answers the question whose answer no longer fits and why, or null when the plan may
 * commit.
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
  // an O4 answered before reading and unsure were asked has no answer that stands; its own `why`
  // field is why it is not read through `shaped`, which takes any object with a `why` for a refusal
  const mission = v.safeParse(MissionAnswerSchema, plannerAnswer(answered['O4']));
  if (!mission.success) return { key: 'O4', why: 'O4 has no answer that stands' };
  const missionWhy = missionProblem(mission.output);
  if (missionWhy !== null) return { key: 'O4', why: missionWhy };
  const spikes = v.safeParse(SpikesAnswerSchema, plannerAnswer(answered['O7']));
  if (!spikes.success) return { key: 'O7', why: 'O7 has no answer that stands' };
  const unknowns = v.safeParse(UnknownsAnswerSchema, answered['R6']);
  const foundation = v.safeParse(FoundationAnswerSchema, answered['O6']);
  const spikesWhy = spikesProblem(spikes.output, {
    unknowns: unknowns.success ? (unknowns.output.items?.length ?? 0) : 0,
    seams: unprovenSeams(foundation.success ? foundation.output : undefined),
    ownerNotes: ownerNotesOf(answered['O7']),
  });
  if (spikesWhy !== null) return { key: 'O7', why: spikesWhy };
  const spikeKeys = spikes.output.spikes.map((spike) => spike.key);
  const parked = shaped('O2', ParkedAnswerSchema);
  if (failed(parked)) return parked;
  const cards = shaped('O9', CardsAnswerSchema);
  if (failed(cards)) return cards;
  const hard = v.safeParse(StoredHardToUndoSchema, answered['R5']);
  const cardsWhy = cardsProblem(cards, {
    spikeKeys,
    fired: parked.marks.filter((mark) => mark.mark === 'fired').map((mark) => mark.entry),
    hardToUndo: hard.success ? (hard.output.items?.length ?? 0) : 0,
  });
  if (cardsWhy !== null) return { key: 'O9', why: cardsWhy };
  const acceptance = shaped('O10', AcceptanceAnswerSchema);
  if (failed(acceptance)) return acceptance;
  const cardKeys = cards.cards.map((card) => card.key);
  const acceptanceWhy = acceptanceProblem(acceptance, cardKeys, ranBeforeKeysOf(cards.cards));
  if (acceptanceWhy !== null) return { key: 'O10', why: acceptanceWhy };
  return closingProblem(answered, cardKeys);
};

// The commit's checks of O12 and O13, after the cards (commitProblem).
const closingProblem = (
  answered: Readonly<Record<string, unknown>>,
  cardKeys: ReadonlyArray<string>,
): { key: string; why: string } | null => {
  const command = v.safeParse(CommandAnswerSchema, answered['O12']);
  if (!command.success) return { key: 'O12', why: 'O12 has no answer that stands' };
  const offered = [...new Set(command.output.verify.flatMap((entry) => entry.lenses))];
  const commandWhy = commandProblem(command.output, cardKeys, offered);
  if (commandWhy !== null) return { key: 'O12', why: commandWhy };
  const docs = v.safeParse(DocsAnswerSchema, answered['O13']);
  if (!docs.success) return { key: 'O13', why: 'O13 has no answer that stands' };
  const docsWhy = docsProblem(docs.output);
  return docsWhy === null ? null : { key: 'O13', why: docsWhy };
};
