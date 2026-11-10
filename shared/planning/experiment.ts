import * as v from 'valibot';
import { ShortText, Text } from './answers';
import { KeySchema, list } from './rapid';
import { cents, CopyId, Currency, loopTargets, Money } from './strategic';
import type { GateScope } from './strategic';

/*
 * The experiment sequence: one round of a strategic plan's line of effort, planned just in time as
 * a child plan with its cards (.claude/plans/planning-tool-decisions.md, "Research and
 * experiments"). The shapes plan_answer takes for E1 to E7 and the checks that need nothing but the
 * answers and the parent's facts the server hands in (its channels, segments, approval gates and
 * cap, and the rounds the line has had). The checks that read the board are in
 * server/modules/planning/experiment.ts.
 *
 * The order the engine enforces: the measurement-setup card comes before every cell card, each cell
 * card waits on the approvals its parent's copy and claims gates ask for, the readout waits on every
 * cell, the decision card on the readout; the decision rule is answered before the cards exist and is
 * written on the plan and the decision card at the commit, never after; a round past the line's
 * round cap waits on the owner; and the round's cost, with what the parent has committed already,
 * stays under the parent's spend cap.
 */

export const EXPERIMENT_CAPS = {
  carriedIntents: 5,
  cells: 6,
  tracking: 20,
  approvals: 20,
  cardDone: 20,
  cardDeps: 30,
  roundCap: 20,
  windowDays: 180,
  sample: 10_000_000,
} as const;

// The gates whose approval every cell waits on: what a cell publishes is its copy and its claims.
export const CELL_GATES: ReadonlyArray<GateScope> = ['copy', 'claims'];

// E1: what this round learns, from the parent's S4, why the line's entry condition holds now, and
// the parent's and grandparent's intent carried word for word.
export const LearnAnswerSchema = v.strictObject({
  learns: Text,
  entryHolds: Text,
  carriedIntent: list(Text, EXPERIMENT_CAPS.carriedIntents),
});
export type LearnAnswer = v.InferOutput<typeof LearnAnswerSchema>;

// E2: the cells, a fixed window, and a minimum sample or "directional only".
export const CellsAnswerSchema = v.strictObject({
  cells: list(
    v.strictObject({ key: KeySchema, segment: ShortText, copyId: CopyId, channel: ShortText }),
    EXPERIMENT_CAPS.cells,
  ),
  windowDays: v.pipe(
    v.number(),
    v.safeInteger(),
    v.minValue(1),
    v.maxValue(EXPERIMENT_CAPS.windowDays),
  ),
  sample: v.strictObject({
    min: v.optional(
      v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(EXPERIMENT_CAPS.sample)),
    ),
    directional: v.optional(v.literal(true)),
  }),
});
export type CellsAnswer = v.InferOutput<typeof CellsAnswerSchema>;

// E3: how the result is read, its baseline and the tracking it needs.
export const MeasurementAnswerSchema = v.strictObject({
  readHow: Text,
  baseline: v.strictObject({
    value: v.optional(v.pipe(v.number(), v.finite())),
    setByThisRound: v.optional(v.literal(true)),
  }),
  tracking: list(
    v.strictObject({ what: ShortText, inPlace: v.boolean() }),
    EXPERIMENT_CAPS.tracking,
  ),
});
export type MeasurementAnswer = v.InferOutput<typeof MeasurementAnswerSchema>;

// E4: the decision rule, before the test: the thresholds, the round cap and the round's cost.
export const DecisionRuleAnswerSchema = v.strictObject({
  promote: Text,
  iterate: Text,
  stop: Text,
  roundCap: v.pipe(
    v.number(),
    v.safeInteger(),
    v.minValue(1),
    v.maxValue(EXPERIMENT_CAPS.roundCap),
  ),
  cost: v.strictObject({ amount: Money, currency: Currency }),
});
export type DecisionRuleAnswer = v.InferOutput<typeof DecisionRuleAnswerSchema>;

// E4 as stored: the hub adds which round this is, and, past the line's round cap, the card it
// filed for the owner's approval and the approval once it came.
export interface StoredDecisionRule extends DecisionRuleAnswer {
  round: number;
  // the line's round cap in force: its first round's, or this answer's on the first round
  lineCap: number;
  taskId?: number;
  approved?: true;
}

// E5: the approvals, each a schedule item for one of the parent's gates, covering the cells named.
export const ApprovalsAnswerSchema = v.strictObject({
  approvals: list(
    v.strictObject({
      key: KeySchema,
      scope: ShortText,
      cells: v.pipe(v.array(KeySchema), v.minLength(1), v.maxLength(EXPERIMENT_CAPS.cells)),
      owner: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    }),
    EXPERIMENT_CAPS.approvals,
  ),
});
export type ApprovalsAnswer = v.InferOutput<typeof ApprovalsAnswerSchema>;

export const cardRoles = ['setup', 'cell', 'readout', 'decision'] as const;
export type CardRole = (typeof cardRoles)[number];

// E6: the round's cards and what each waits on, by key (a card's or an E5 approval's).
export const RoundCardsAnswerSchema = v.strictObject({
  cards: list(
    v.strictObject({
      key: KeySchema,
      role: v.picklist(cardRoles),
      cell: v.optional(KeySchema),
      title: ShortText,
      owner: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
      done: v.pipe(
        v.array(Text),
        v.minLength(1, 'Each card needs at least one done criterion'),
        v.maxLength(EXPERIMENT_CAPS.cardDone),
      ),
      dependsOn: list(KeySchema, EXPERIMENT_CAPS.cardDeps),
    }),
    EXPERIMENT_CAPS.cells + 3,
  ),
});
export type RoundCardsAnswer = v.InferOutput<typeof RoundCardsAnswerSchema>;
export type RoundCard = RoundCardsAnswer['cards'][number];

// E7: when this line stops, and the parent question it loops back to.
export const RoundStopAnswerSchema = v.strictObject({
  when: Text,
  loopsTo: v.picklist(loopTargets),
});
export type RoundStopAnswer = v.InferOutput<typeof RoundStopAnswerSchema>;

const duplicate = (values: ReadonlyArray<string>): string | null => {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
};

// What the parent plan says that the round's answers are held to (its S2 and S6).
export interface ParentFacts {
  channels: ReadonlyArray<string>;
  segments: ReadonlyArray<string>;
  gates: ReadonlyArray<{ scope: GateScope; leadTimeDays: number; approver: string; proof: string }>;
  // the spend cap the parent's S2 recorded; 0 (no paid spend) has no currency
  cap: { amount: number; currency: string | null };
  // what the parent and its other child plans have committed already, in the cap's currency
  committed: number;
}

// E1: what the round learns is a question.
export const learnProblem = (answer: LearnAnswer): string | null =>
  answer.learns.trim().endsWith('?')
    ? null
    : 'learns is a question this round answers: end it with a question mark';

const lower = (text: string): string => text.trim().toLowerCase();

// E2: at least one cell, keys unique, each a segment the parent's S6 names on a channel its S2
// allows, no two cells the same combination; a minimum sample or directional, not both.
export const cellsProblem = (answer: CellsAnswer, parent: ParentFacts): string | null => {
  if (answer.cells.length === 0) return 'Name at least one cell';
  const twice = duplicate(answer.cells.map((cell) => cell.key));
  if (twice !== null) return `Cell key ${twice} is used twice`;
  const segments = parent.segments.map(lower);
  const channels = parent.channels.map(lower);
  for (const cell of answer.cells) {
    if (!segments.includes(lower(cell.segment))) {
      return `Cell ${cell.key}'s segment "${cell.segment}" is not one the parent plan's S6 names: ${parent.segments.join(', ')}`;
    }
    if (!channels.includes(lower(cell.channel))) {
      return `Cell ${cell.key}'s channel "${cell.channel}" is not one the parent plan's S2 allows: ${parent.channels.join(', ')}`;
    }
  }
  const combo = duplicate(
    answer.cells.map((cell) => `${lower(cell.segment)}|${cell.copyId}|${lower(cell.channel)}`),
  );
  if (combo !== null) {
    return 'Two cells are the same segment, message and channel: each cell tests something else';
  }
  const sample = [answer.sample.min, answer.sample.directional].filter(
    (field) => field !== undefined,
  );
  return sample.length === 1
    ? null
    : 'sample needs exactly one of min (the least sample per cell) or directional: true';
};

// E3: a baseline value or set by this round, and at least one thing tracked.
export const measurementProblem = (answer: MeasurementAnswer): string | null => {
  const baseline = [answer.baseline.value, answer.baseline.setByThisRound].filter(
    (field) => field !== undefined,
  );
  if (baseline.length !== 1) return 'baseline needs exactly one of value or setByThisRound: true';
  return answer.tracking.length === 0
    ? 'Name at least one thing the measurement tracks, and whether it is in place'
    : null;
};

/*
 * E4's cost against the cap the parent plan's S2 recorded: in the cap's currency, and with what the
 * parent and its other children have committed, at or under the cap. Exactly at the cap passes; a
 * parent with no paid spend (cap 0) passes only a round that costs 0.
 */
export const costProblem = (answer: DecisionRuleAnswer, parent: ParentFacts): string | null => {
  const total = cents(parent.committed) + cents(answer.cost.amount);
  if (cents(parent.cap.amount) === 0) {
    return total > 0
      ? `The parent plan's spend cap is 0, no paid spend: the round costs 0, or the owner gives the parent a cap`
      : null;
  }
  if (answer.cost.currency !== parent.cap.currency) {
    return `The round's cost is in the parent's cap currency, ${parent.cap.currency ?? ''}`;
  }
  return total > cents(parent.cap.amount)
    ? `The round costs ${answer.cost.amount} ${answer.cost.currency}, and with the ${parent.committed} committed already that is over the parent's spend cap of ${parent.cap.amount}: lower the cost, or the owner gives the parent a higher cap`
    : null;
};

// E5: keys unique; each approval for a gate the parent has, covering cells of E2; every cell has
// an approval for each copy or claims gate the parent has.
export const approvalsProblem = (
  answer: ApprovalsAnswer,
  { cells, parent }: { cells: ReadonlyArray<string>; parent: ParentFacts },
): string | null => {
  const twice = duplicate(answer.approvals.map((approval) => approval.key));
  if (twice !== null) return `Approval key ${twice} is used twice`;
  const scopes = parent.gates.map((gate) => gate.scope as string);
  for (const approval of answer.approvals) {
    if (!scopes.includes(approval.scope)) {
      return `Approval ${approval.key}'s scope ${approval.scope} is not a gate of the parent plan's S2 (${scopes.join(', ') || 'none'})`;
    }
    const stray = approval.cells.find((cell) => !cells.includes(cell));
    if (stray !== undefined) {
      return `Approval ${approval.key} names cell ${stray}, which E2 does not have`;
    }
  }
  for (const gate of parent.gates.filter((entry) => CELL_GATES.includes(entry.scope))) {
    const bare = cells.find(
      (cell) =>
        !answer.approvals.some(
          (approval) => approval.scope === gate.scope && approval.cells.includes(cell),
        ),
    );
    if (bare !== undefined) {
      return `Cell ${bare} has no ${gate.scope} approval: the parent's ${gate.scope} gate (${gate.approver}, ${gate.leadTimeDays} days) comes before any cell runs`;
    }
  }
  return null;
};

/*
 * E6: one setup card, one card per E2 cell, one readout and one decision; keys unique and none an
 * approval's; every dependency a card or an approval; each cell card waits on the setup card and on
 * every approval covering its cell; the readout waits on every cell card; the decision card on the
 * readout. A cell that would run before its measurement is set up is refused here.
 */
export const roundCardsProblem = (
  answer: RoundCardsAnswer,
  context: { cells: ReadonlyArray<string>; approvals: ApprovalsAnswer['approvals'] },
): string | null => shapeProblem(answer.cards, context) ?? orderProblem(answer.cards, context);

// E6's cards by what they are: one of each role, one cell card per cell, every key known.
const shapeProblem = (
  cards: ReadonlyArray<RoundCard>,
  { cells, approvals }: { cells: ReadonlyArray<string>; approvals: ApprovalsAnswer['approvals'] },
): string | null => {
  const keys = cards.map((card) => card.key);
  const twice = duplicate(keys);
  if (twice !== null) return `Card key ${twice} is used twice`;
  const approvalKeys = approvals.map((approval) => approval.key);
  const clash = keys.find((key) => approvalKeys.includes(key));
  if (clash !== undefined) return `Card key ${clash} is an approval's key: give the card its own`;
  for (const role of ['setup', 'readout', 'decision'] as const) {
    const count = cards.filter((card) => card.role === role).length;
    if (count !== 1) return `A round has exactly one ${role} card; this has ${count}`;
  }
  for (const card of cards) {
    if ((card.role === 'cell') !== (card.cell !== undefined)) {
      return card.role === 'cell'
        ? `Cell card ${card.key} names the E2 cell it runs in cell`
        : `Card ${card.key} is a ${card.role} card and takes no cell`;
    }
    const unknown = card.dependsOn.find(
      (key) => !keys.includes(key) && !approvalKeys.includes(key),
    );
    if (unknown !== undefined) {
      return `Card ${card.key} waits on ${unknown}, which is neither a card nor an E5 approval`;
    }
    if (card.dependsOn.includes(card.key)) return `Card ${card.key} waits on itself`;
  }
  const covered = cards.filter((card) => card.role === 'cell').map((card) => card.cell ?? '');
  const again = duplicate(covered);
  if (again !== null) return `Cell ${again} has two cell cards`;
  const missing = cells.find((cell) => !covered.includes(cell));
  if (missing !== undefined) return `Cell ${missing} of E2 has no cell card`;
  const stray = covered.find((cell) => !cells.includes(cell));
  return stray === undefined ? null : `Cell ${stray} is not a cell of E2`;
};

// E6's order: setup first, each cell after it and its approvals, the readout after every cell,
// the decision after the readout, and no loop.
const orderProblem = (
  cards: ReadonlyArray<RoundCard>,
  { approvals }: { approvals: ApprovalsAnswer['approvals'] },
): string | null => {
  const approvalKeys = approvals.map((approval) => approval.key);
  const setup = cards.find((card) => card.role === 'setup');
  const readout = cards.find((card) => card.role === 'readout');
  const decision = cards.find((card) => card.role === 'decision');
  if (setup === undefined || readout === undefined || decision === undefined) return null;
  const later = setup.dependsOn.find((key) => !approvalKeys.includes(key));
  if (later !== undefined) {
    return `The setup card ${setup.key} waits on card ${later}: the measurement is set up first, before any card of the round`;
  }
  const cellCards = cards.filter((card) => card.role === 'cell');
  for (const card of cellCards) {
    const why = cellOrderProblem(card, { setup, readout, decision, approvals });
    if (why !== null) return why;
  }
  const unread = cellCards.find((card) => !readout.dependsOn.includes(card.key));
  if (unread !== undefined) {
    return `The readout card ${readout.key} does not wait on cell card ${unread.key}: the readout reads every cell`;
  }
  if (readout.dependsOn.includes(decision.key)) {
    return 'The readout comes before the decision, not after it';
  }
  if (!decision.dependsOn.includes(readout.key)) {
    return `The decision card ${decision.key} does not wait on the readout card ${readout.key}: the decision follows the readout`;
  }
  try {
    roundOrder(cards);
    return null;
  } catch {
    return 'The cards wait on each other in a loop: cells run side by side unless one truly needs another';
  }
};

// One cell card's order: after the setup card and every approval covering its cell, before the
// readout and the decision.
const cellOrderProblem = (
  card: RoundCard,
  {
    setup,
    readout,
    decision,
    approvals,
  }: {
    setup: RoundCard;
    readout: RoundCard;
    decision: RoundCard;
    approvals: ApprovalsAnswer['approvals'];
  },
): string | null => {
  if (!card.dependsOn.includes(setup.key)) {
    return `Cell card ${card.key} does not wait on the setup card ${setup.key}: no cell runs before its measurement is set up`;
  }
  const unmet = approvals.find(
    (approval) =>
      approval.cells.includes(card.cell ?? '') && !card.dependsOn.includes(approval.key),
  );
  if (unmet !== undefined) {
    return `Cell card ${card.key} does not wait on approval ${unmet.key} (${unmet.scope}): a cell runs only once its approvals are in`;
  }
  const ahead = card.dependsOn.find((key) => key === readout.key || key === decision.key);
  return ahead === undefined
    ? null
    : `Cell card ${card.key} waits on ${ahead}, which comes after the cells`;
};

// The cards in an order where each comes after what it waits on among them.
export const roundOrder = (cards: ReadonlyArray<RoundCard>): Array<RoundCard> => {
  const keys = new Set(cards.map((card) => card.key));
  const placed = new Set<string>();
  const order: Array<RoundCard> = [];
  while (order.length < cards.length) {
    const ready = cards.filter(
      (card) =>
        !placed.has(card.key) && card.dependsOn.every((key) => !keys.has(key) || placed.has(key)),
    );
    if (ready.length === 0) throw new Error('The round cards wait on each other in a loop');
    for (const card of ready) {
      placed.add(card.key);
      order.push(card);
    }
  }
  return order;
};

// The round cap's rule: round `round` of a line whose cap is `cap` waits on the owner past it.
export const pastRoundCap = (round: number, cap: number): boolean => round > cap;
