import * as v from 'valibot';
import { ShortText, Text } from './answers';
import { CitedSchema } from './brainstorm';
import { KeySchema, list } from './rapid';

/*
 * The strategic sequence (.claude/plans/planning-tool-decisions.md, "Strategic"): a goal with a
 * number and a date, planned as a parent plan with lines of effort and no cards. The shapes
 * plan_answer takes for S1 to S7 and the checks that need nothing but the answers and the facts the
 * server hands in (the lessons shown, today's date). The checks that read the owner's messages, the
 * board or the org chart are in server/modules/planning/checks.ts.
 *
 * Money is a number of the currency's major units with at most two decimals (12.5 is twelve and a
 * half), compared in hundredths so no float sum drifts.
 */

export const STRATEGIC_CAPS = {
  channels: 30,
  gates: 20,
  constraints: 30,
  lessons: 50,
  guardrails: 20,
  measures: 20,
  messages: 20,
  proofs: 10,
  lines: 12,
  lineExits: 10,
  lineAfter: 12,
  notYet: 30,
} as const;

// The most money any answer names, in major units: it keeps every sum of hundredths a safe integer.
export const MONEY_MAX = 1_000_000_000;

// The longest an approval gate's lead time may be, in days.
export const LEAD_TIME_MAX_DAYS = 365;

export const IsoDate = v.pipe(v.string(), v.trim(), v.isoDate('A date is YYYY-MM-DD'));

export const Money = v.pipe(
  v.number(),
  v.finite(),
  v.minValue(0, 'An amount is 0 or more'),
  v.maxValue(MONEY_MAX, `An amount is at most ${MONEY_MAX}`),
  v.check(
    (amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6,
    'An amount has at most two decimals',
  ),
);

// An amount in hundredths of its currency, for comparing and summing.
export const cents = (amount: number): number => Math.round(amount * 100);

export const Currency = v.pipe(
  v.string(),
  v.regex(/^[A-Z]{3}$/u, 'A currency is its three-letter code in capitals, such as USD'),
);

export const capPeriods = ['once', 'week', 'month', 'quarter', 'year'] as const;
export type CapPeriod = (typeof capPeriods)[number];

// A reference to something the plan stands on: a path or id, its date and a confidence label.
const confidences = ['high', 'medium', 'low'] as const;
const SourceRef = v.strictObject({
  ref: ShortText,
  date: IsoDate,
  confidence: v.picklist(confidences),
});

// S1: the owner's mission quoted word for word (or proposed for approval), with the target number
// and date. Exactly one of quote and proposal.
const TargetSchema = v.strictObject({
  number: v.pipe(v.number(), v.finite(), v.gtValue(0, 'The target number is above 0')),
  unit: ShortText,
  by: IsoDate,
});

export const GoalIntentAnswerSchema = v.strictObject({
  quote: v.optional(Text),
  proposal: v.optional(Text),
  target: TargetSchema,
});
export type GoalIntentAnswer = v.InferOutput<typeof GoalIntentAnswerSchema>;

// S1 as stored: the hub adds the quote's message, or the proposal's card and its approval, as R3's.
export const StoredGoalSchema = v.object({
  quote: v.optional(v.string()),
  proposal: v.optional(v.string()),
  target: TargetSchema,
});

export const gateScopes = [
  'copy',
  'creative',
  'claims',
  'legal',
  'brand',
  'spend',
  'data',
  'other',
] as const;
export type GateScope = (typeof gateScopes)[number];

export const constraintKinds = [
  'region',
  'language',
  'blackout',
  'vendor',
  'privacy',
  'legal',
  'other',
] as const;

export const reallocations = ['owner', 'withinCap'] as const;

/*
 * S2's spend cap: the most this plan and its child plans may commit, which only the owner decides,
 * so it is the owner's own words (quote) or the planner's proposal the owner approves on a card,
 * exactly one. It belongs to this plan, and so to the product the plan grows: no cap is stored
 * anywhere else. Amount 0 is no paid spend and needs no currency or period; a cap above 0 names both.
 */
const SpendCapFields = {
  quote: v.optional(Text),
  proposal: v.optional(Text),
  amount: Money,
  currency: v.optional(Currency),
  period: v.optional(v.picklist(capPeriods)),
  // the amount already committed against it, before this plan
  committed: v.optional(Money, 0),
};

const constraintsEntries = {
  channels: list(ShortText, STRATEGIC_CAPS.channels),
  approvalGates: list(
    v.strictObject({
      scope: v.picklist(gateScopes),
      approver: ShortText,
      leadTimeDays: v.pipe(
        v.number(),
        v.safeInteger(),
        v.minValue(0),
        v.maxValue(LEAD_TIME_MAX_DAYS),
      ),
      proof: Text,
    }),
    STRATEGIC_CAPS.gates,
  ),
  pauseAuthority: v.strictObject({ who: ShortText, within: ShortText }),
  reallocation: v.optional(v.picklist(reallocations), 'owner'),
  other: v.optional(
    list(
      v.strictObject({ kind: v.picklist(constraintKinds), text: Text }),
      STRATEGIC_CAPS.constraints,
    ),
    [],
  ),
  // the owner's own B5 words, copied exactly (brainstorm.ts citeProblem)
  ownerConstraints: v.optional(CitedSchema),
};

// S2: the limits that decide which objectives are possible, asked before the objective.
export const ConstraintsAnswerSchema = v.strictObject({
  spendCap: v.strictObject(SpendCapFields),
  ...constraintsEntries,
});
export type ConstraintsAnswer = v.InferOutput<typeof ConstraintsAnswerSchema>;

// S2 as stored: the hub adds the quote's message, or the proposal's card and its approval, beside
// the answer; an answer stored before the cap was a plan answer may carry fields since dropped.
export const StoredConstraintsSchema = v.object({
  spendCap: v.object(SpendCapFields),
  ...constraintsEntries,
});
export type StoredConstraints = v.InferOutput<typeof StoredConstraintsSchema>;

// A spend cap in words: 0 is no paid spend.
export const capText = (cap: StoredConstraints['spendCap']): string =>
  cents(cap.amount) === 0
    ? 'no paid spend (a cap of 0)'
    : `${cap.amount} ${cap.currency ?? ''} per ${cap.period ?? ''}`;

export const ownDataStates = ['yes', 'partial', 'no'] as const;
export const lessonMarks = ['consulted', 'notApplicable'] as const;

// S3: the evidence the plan stands on: the owner's own data with a baseline, the product's fact
// sheet, and a mark on every lesson the hub shows.
export const EvidenceAnswerSchema = v.strictObject({
  ownData: v.strictObject({
    status: v.picklist(ownDataStates),
    ref: v.optional(v.strictObject({ ...SourceRef.entries, expires: IsoDate })),
  }),
  factSheet: v.strictObject({
    ref: v.optional(SourceRef),
    none: v.optional(ShortText),
  }),
  lessons: list(
    v.strictObject({
      lessonId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
      mark: v.picklist(lessonMarks),
    }),
    STRATEGIC_CAPS.lessons,
  ),
});
export type EvidenceAnswer = v.InferOutput<typeof EvidenceAnswerSchema>;

export const drives = ['unknown', 'constraint', 'both'] as const;
export const constraintAreas = [
  'acquisition',
  'activation',
  'retention',
  'monetisation',
  'capacity',
  'other',
] as const;

// S4: what drives the plan: its biggest unknown, its binding constraint, or both.
export const DriversAnswerSchema = v.strictObject({
  drive: v.picklist(drives),
  unknown: v.optional(Text),
  constraint: v.optional(v.strictObject({ area: v.picklist(constraintAreas), why: Text })),
});
export type DriversAnswer = v.InferOutput<typeof DriversAnswerSchema>;

const Value = v.pipe(v.number(), v.finite());

// S5: the objective for this phase, its guardrails, and its measures.
export const ObjectiveMeasuresAnswerSchema = v.strictObject({
  objective: v.strictObject({ kind: v.picklist(['learn', 'move']), text: Text }),
  guardrails: list(
    v.strictObject({ text: ShortText, limit: ShortText }),
    STRATEGIC_CAPS.guardrails,
  ),
  effectiveness: list(
    v.strictObject({
      text: ShortText,
      baseline: v.strictObject({
        value: v.optional(Value),
        // the first round of tests measures it
        setByRound1: v.optional(v.literal(true)),
      }),
      target: v.strictObject({
        value: v.optional(Value),
        min: v.optional(Value),
        max: v.optional(Value),
      }),
      by: IsoDate,
      source: ShortText,
      // the owner's own B3 words the measure rests on (brainstorm.ts citeProblem)
      owner: v.optional(CitedSchema),
    }),
    STRATEGIC_CAPS.measures,
  ),
  performance: list(
    v.strictObject({ text: ShortText, source: ShortText }),
    STRATEGIC_CAPS.measures,
  ),
});
export type ObjectiveMeasuresAnswer = v.InferOutput<typeof ObjectiveMeasuresAnswerSchema>;

// A published message is named by its copy id, never written out: no spaces, so prose cannot pass
// as an id.
export const CopyId = v.pipe(
  v.string(),
  v.trim(),
  v.regex(
    /^[A-Za-z0-9][\w.:/#-]{0,99}$/u,
    'A copy id is up to 100 letters, digits and . : / # _ -, with no spaces: the published words live where the id points, never in the plan',
  ),
);

export const proofSources = ['ownData', 'factSheet', 'lesson', 'cited'] as const;

// S6: positioning and one message per segment, each with the proof that backs it.
export const PositioningAnswerSchema = v.strictObject({
  statement: Text,
  messages: list(
    v.strictObject({
      segment: ShortText,
      copyId: CopyId,
      proof: v.pipe(
        v.array(
          v.strictObject({
            source: v.picklist(proofSources),
            lessonId: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
            cite: v.optional(ShortText),
          }),
        ),
        v.minLength(1, 'Each message needs at least one proof'),
        v.maxLength(STRATEGIC_CAPS.proofs),
      ),
    }),
    STRATEGIC_CAPS.messages,
  ),
});
export type PositioningAnswer = v.InferOutput<typeof PositioningAnswerSchema>;

// The questions a stop rule may loop back to.
export const loopTargets = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;

// S7: the lines of effort, parallel unless one names the lines it comes after.
export const LinesAnswerSchema = v.strictObject({
  lines: list(
    v.strictObject({
      key: KeySchema,
      goal: Text,
      childType: ShortText,
      // the lines this one comes after; [] for none, the usual case
      after: list(KeySchema, STRATEGIC_CAPS.lineAfter),
      entry: Text,
      exit: v.pipe(
        v.array(Text),
        v.minLength(1, 'Each line needs at least one exit criterion'),
        v.maxLength(STRATEGIC_CAPS.lineExits),
      ),
      stopRule: v.strictObject({ when: Text, loopsTo: v.picklist(loopTargets) }),
      owner: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    }),
    STRATEGIC_CAPS.lines,
  ),
  notYet: list(Text, STRATEGIC_CAPS.notYet),
  reviewBy: IsoDate,
});
export type LinesAnswer = v.InferOutput<typeof LinesAnswerSchema>;
export type LinePlan = LinesAnswer['lines'][number];

const duplicate = (values: ReadonlyArray<string | number>): string | number | null => {
  const seen = new Set<string | number>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
};

const given = (fields: Record<string, unknown>, names: ReadonlyArray<string>): number =>
  names.filter((name) => fields[name] !== undefined).length;

// S1 before the owner's messages are searched: a quote or a proposal, and a target date to come.
export const goalIntentProblem = (answer: GoalIntentAnswer, today: string): string | null => {
  if (given(answer, ['quote', 'proposal']) !== 1) return 'Give exactly one of quote or proposal';
  return answer.target.by <= today
    ? `The target date ${answer.target.by} is not after today (${today}): a goal is reached later`
    : null;
};

/*
 * S2: the spend cap comes from the owner, as exactly one of a quote of their words or a proposal
 * for their approval; a cap above 0 names its currency and period; what is committed already fits
 * under it; channels are named once; one gate per scope.
 */
export const constraintsProblem = (answer: ConstraintsAnswer): string | null => {
  const cap = answer.spendCap;
  if (given(cap, ['quote', 'proposal']) !== 1) {
    return 'The spend cap is the owner\'s to decide: give exactly one of spendCap.quote (the owner\'s words that set it, such as "no paid spend") or spendCap.proposal (your proposal, which goes to the owner for approval)';
  }
  if (cents(cap.amount) > 0 && (cap.currency === undefined || cap.period === undefined)) {
    return `A spend cap above 0 names its currency and period: ${cap.amount} in what currency, per once, week, month, quarter or year`;
  }
  if (cents(cap.committed) > cents(cap.amount)) {
    return `committed (${cap.committed}) is over the cap (${cap.amount}): the plan cannot start over its cap`;
  }
  if (answer.channels.length === 0) return 'Name at least one allowed channel';
  const channel = duplicate(answer.channels.map((name) => name.toLowerCase()));
  if (channel !== null) return `Channel "${channel}" is named twice`;
  const scope = duplicate(answer.approvalGates.map((gate) => gate.scope));
  return scope === null
    ? null
    : `Two approval gates have scope ${scope}: one gate per scope, with one approver`;
};

// S3: own data with a reference when there is some, and none without; a fact sheet or why there is
// none; each reference dated no later than today, and own data expiring after its date; every
// lesson the hub showed marked once and no other.
export const evidenceProblem = (
  answer: EvidenceAnswer,
  shownLessons: ReadonlyArray<number>,
  today: string,
): string | null => {
  const { ownData, factSheet } = answer;
  if (ownData.status === 'no' && ownData.ref !== undefined) {
    return 'ownData status no takes no ref: say partial or yes to name one';
  }
  if (ownData.status !== 'no' && ownData.ref === undefined) {
    return `ownData status ${ownData.status} needs ref: where the data is, its date, a confidence label and when it expires`;
  }
  if (ownData.ref !== undefined) {
    if (ownData.ref.date > today) return `ownData's date ${ownData.ref.date} is after today`;
    if (ownData.ref.expires <= ownData.ref.date) {
      return 'ownData expires after the date it was taken';
    }
  }
  if (given(factSheet, ['ref', 'none']) !== 1) {
    return 'factSheet needs exactly one of ref (its path or id, date and confidence) or none (why there is none)';
  }
  if (factSheet.ref !== undefined && factSheet.ref.date > today) {
    return `The fact sheet's date ${factSheet.ref.date} is after today`;
  }
  const ids = answer.lessons.map((mark) => mark.lessonId);
  const twice = duplicate(ids);
  if (twice !== null) return `Lesson ${twice} is marked twice`;
  const extra = ids.find((id) => !shownLessons.includes(id));
  if (extra !== undefined) return `Lesson ${extra} was not shown: mark only the lessons listed`;
  const missing = shownLessons.filter((id) => !ids.includes(id));
  return missing.length === 0
    ? null
    : `Every lesson shown needs a mark (consulted or notApplicable; all notApplicable says none apply); missing: ${missing.map((id) => `lesson ${id}`).join(', ')}`;
};

// S4: the unknown when the drive is one, the constraint when it is one; the unknown is a question.
export const driversProblem = (answer: DriversAnswer): string | null => {
  const wantsUnknown = answer.drive !== 'constraint';
  const wantsConstraint = answer.drive !== 'unknown';
  if (wantsUnknown !== (answer.unknown !== undefined)) {
    return wantsUnknown
      ? `drive ${answer.drive} needs unknown: the single thing that would change the plan most, as a question`
      : 'drive constraint takes no unknown: say both to name one';
  }
  if (wantsConstraint !== (answer.constraint !== undefined)) {
    return wantsConstraint
      ? `drive ${answer.drive} needs constraint: the binding one, its area and why`
      : 'drive unknown takes no constraint: say both to name one';
  }
  return answer.unknown !== undefined && !answer.unknown.trim().endsWith('?')
    ? 'unknown is a question: end it with a question mark'
    : null;
};

// S5: the objective follows S4 (learn needs an unknown, move a constraint); at least one guardrail,
// measure of effectiveness and of performance; each baseline a value or set by round 1; each target
// a value or a range from min to max; each date after today and no later than the goal's.
export const objectiveProblem = (
  answer: ObjectiveMeasuresAnswer,
  {
    drive,
    goalBy,
    today,
  }: { drive: DriversAnswer['drive'] | null; goalBy: string | null; today: string },
): string | null => {
  const { kind } = answer.objective;
  if (drive === 'constraint' && kind === 'learn') {
    return 'S4 names a constraint and no unknown, so the objective moves it: kind move';
  }
  if (drive === 'unknown' && kind === 'move') {
    return 'S4 names an unknown and no constraint, so the objective learns it: kind learn';
  }
  if (answer.guardrails.length === 0) {
    return 'Name at least one guardrail: what must not get worse while the plan runs';
  }
  if (answer.effectiveness.length === 0) {
    return 'Name at least one measure of effectiveness: did the plan reach its goal';
  }
  if (answer.performance.length === 0) {
    return 'Name at least one measure of performance: did the work get done';
  }
  for (const [index, measure] of answer.effectiveness.entries()) {
    const name = `Measure of effectiveness ${index + 1}`;
    if (given(measure.baseline, ['value', 'setByRound1']) !== 1) {
      return `${name} needs baseline with exactly one of value or setByRound1: true`;
    }
    const { value, min, max } = measure.target;
    if (
      value === undefined
        ? min === undefined || max === undefined
        : min !== undefined || max !== undefined
    ) {
      return `${name} needs target with value, or a range with both min and max`;
    }
    if (min !== undefined && max !== undefined && min > max) {
      return `${name}'s target range runs from ${min} up to ${max}: min is not above max`;
    }
    if (measure.by <= today) return `${name}'s date ${measure.by} is not after today`;
    if (goalBy !== null && measure.by > goalBy) {
      return `${name}'s date ${measure.by} is after the goal's (${goalBy})`;
    }
  }
  return null;
};

// S6: one message per segment, each proof traced to S3's sources (own data or the fact sheet named
// there, a lesson marked consulted) or cited.
export const positioningProblem = (
  answer: PositioningAnswer,
  evidence: EvidenceAnswer | undefined,
): string | null => {
  if (answer.messages.length === 0) return 'Name at least one segment and its message';
  const segment = duplicate(answer.messages.map((message) => message.segment.toLowerCase()));
  if (segment !== null) return `Segment "${segment}" has two messages: one message per segment`;
  const consulted = (evidence?.lessons ?? [])
    .filter((mark) => mark.mark === 'consulted')
    .map((mark) => mark.lessonId);
  for (const message of answer.messages) {
    for (const proof of message.proof) {
      const where = `The proof for "${message.segment}"`;
      if (proof.source === 'ownData' && (evidence?.ownData.status ?? 'no') === 'no') {
        return `${where} cites own data, and S3 has none`;
      }
      if (proof.source === 'factSheet' && evidence?.factSheet.ref === undefined) {
        return `${where} cites the fact sheet, and S3 names none`;
      }
      if (
        proof.source === 'lesson' &&
        (proof.lessonId === undefined || !consulted.includes(proof.lessonId))
      ) {
        return `${where} names a lesson S3 did not mark consulted: give lessonId of one it did`;
      }
      if (proof.source === 'cited' && proof.cite === undefined) {
        return `${where} is cited: give cite, the source it comes from`;
      }
    }
  }
  return null;
};

// The keys each line reaches by following its after lines.
const reachOf = (lines: ReadonlyArray<LinePlan>): Map<string, Set<string>> => {
  const edges = new Map(lines.map((line) => [line.key, line.after]));
  return new Map(
    lines.map((line) => {
      const seen = new Set<string>();
      const frontier = [...line.after];
      while (frontier.length > 0) {
        const next = frontier.pop();
        if (next === undefined || seen.has(next)) continue;
        seen.add(next);
        frontier.push(...(edges.get(next) ?? []));
      }
      return [line.key, seen];
    }),
  );
};

// S7: at least one line, keys unique; each child type is a style the hub can plan; after names
// other lines, with no loop; a review date after today.
export const linesProblem = (
  answer: LinesAnswer,
  { childTypes, today }: { childTypes: ReadonlyArray<string>; today: string },
): string | null => {
  const { lines } = answer;
  if (lines.length === 0) return 'Name at least one line of effort';
  const keys = lines.map((line) => line.key);
  const twice = duplicate(keys);
  if (twice !== null) return `Line key ${twice} is used twice`;
  for (const line of lines) {
    if (!childTypes.includes(line.childType)) {
      return `Line ${line.key}'s childType ${line.childType} is not a style the hub plans: pick ${childTypes.join(' or ')}`;
    }
    if (line.after.includes(line.key)) return `Line ${line.key} comes after itself`;
    const unknown = line.after.find((key) => !keys.includes(key));
    if (unknown !== undefined) {
      return `Line ${line.key} comes after ${unknown}, which is not a line`;
    }
    const again = duplicate(line.after);
    if (again !== null) return `Line ${line.key} names ${again} twice in after`;
  }
  const reach = reachOf(lines);
  const looped = keys.find((key) => reach.get(key)?.has(key) === true);
  if (looped !== undefined) {
    return `The after lines loop through ${looped}: lines run in parallel unless one truly waits on another`;
  }
  return answer.reviewBy <= today ? `The review date ${answer.reviewBy} is not after today` : null;
};

// Today's date in UTC, as the date checks compare it.
export const todayOf = (now: Date = new Date()): string => now.toISOString().slice(0, 10);
