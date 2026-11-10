import * as v from 'valibot';
import {
  AreasAnswerSchema,
  HardToUndoAnswerSchema,
  IntentAnswerSchema,
  ObjectiveAnswerSchema,
  StoredHardToUndoSchema,
  UnknownsAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import {
  areasProblem,
  hardToUndoProblem,
  intentProblem,
  objectiveProblem,
  unknownsProblem,
} from '../../../shared/planning/checks';
import {
  AcceptanceAnswerSchema,
  acceptanceProblem,
  ApproachAnswerSchema,
  approachProblem,
  CardsAnswerSchema,
  cardsProblem,
  CommandAnswerSchema,
  commandProblem,
  FoundationAnswerSchema,
  foundationProblem,
  MeasuresAnswerSchema,
  measuresProblem,
  MissionAnswerSchema,
  missionProblem,
  OverlapAnswerSchema,
  overlapProblem,
  ParkedAnswerSchema,
  parkedProblem,
  SituationAnswerSchema,
  situationProblem,
  SpikesAnswerSchema,
  spikesProblem,
  SupportAnswerSchema,
  supportProblem,
  unprovenSeams,
} from '../../../shared/planning/rapid';
import { DocsAnswerSchema, docsProblem } from '../../../shared/planning/docs';
import {
  ApprovalsAnswerSchema,
  approvalsProblem,
  CellsAnswerSchema,
  cellsProblem,
  costProblem,
  DecisionRuleAnswerSchema,
  LearnAnswerSchema,
  learnProblem,
  MeasurementAnswerSchema,
  measurementProblem,
  RoundCardsAnswerSchema,
  roundCardsProblem,
} from '../../../shared/planning/experiment';
import type { StoredDecisionRule } from '../../../shared/planning/experiment';
import {
  ConstraintsAnswerSchema,
  constraintsProblem,
  DriversAnswerSchema,
  driversProblem,
  EvidenceAnswerSchema,
  evidenceProblem,
  GoalIntentAnswerSchema,
  goalIntentProblem,
  LinesAnswerSchema,
  linesProblem,
  ObjectiveMeasuresAnswerSchema,
  objectiveProblem as goalObjectiveProblem,
  PositioningAnswerSchema,
  positioningProblem,
  StoredGoalSchema,
  todayOf,
} from '../../../shared/planning/strategic';
import { childTypes } from '../../../shared/planning/sequences';
import type { CheckKind, Question } from '../../../shared/planning/sequences';
import { splitCitation } from '../../../shared/validation/Citation';
import { delegateReach } from '../org/reach';
import { lineRounds, parentFacts, parentLineOf, shownLessons } from './parent';
import type { ParentLine } from './parent';
import { findOwnerQuote, missingText, sourceOf, squeezed } from './quotes';
import {
  ancestorIntents,
  foundPaths,
  lensesFor,
  overlapFlags,
  parkedFor,
  pathsProblem,
} from './reads';
import type { PlanContext } from './reads';

/*
 * The checks a planning answer runs before it is recorded (shared/planning/sequences.ts names each
 * question's check). Every answer is first parsed against its question's shape; then the check of
 * its kind runs, the pure ones from shared/planning/checks.ts and rapid.ts, and these that look
 * outside the answer (reads.ts):
 *  - intent (R3): a quote must be the owner's own words, found in one block of a message the owner
 *    typed that opened a turn: a stored message in one of this user's sessions, or the message the
 *    caller's running turn started with, which the hub holds until the CLI stores it (planning/
 *    quotes.ts, sessions/transcript.ts typedWords: a block the hub wrapped as its own, a task's
 *    notification or a compaction summary never counts, nor does any block of a message that merged
 *    several), on word boundaries. Whitespace may differ; nothing else may. The answer is stored
 *    with that message's id, or its uuid when it is not stored yet.
 *  - areas (R4), situation (O3) and cards (O9): every path must exist in the workspace of the
 *    caller's session's project, resolved inside it (a path whose real location is outside the
 *    workspace counts as missing).
 *  - overlap (O1) and parked (O2): the answer covers exactly what the hub shows with the question,
 *    worked out again as the answer is checked.
 *  - mission (O4): a parent plan is one of the user's plans, not this one, and its intent and its
 *    parent's are carried word for word (whitespace may differ), and each unsure item is a question.
 *  - spikes (O7) and cards (O9): each owner is the caller's agent or an agent it leads.
 *  - command (O12): every card of O9 is listed, and each lens is one the hub shows: carried by an
 *    allowed verifier agent (the plan's list, else the org's; board/verify.ts).
 *  - docs (O13): the owner is the caller's agent or one it leads, as in O9; a doc to update is in
 *    the workspace, like every other path the answers name, and a new one is not there yet.
 *  - strategic (S1 to S7, shared/planning/strategic.ts): S1's quote is found as R3's is, and so is
 *    S2's spend cap quote (the cap is the owner's answer: quoted, or proposed for their approval);
 *    S3 marks the lessons the hub shows; S7's line owners are the caller's agent or ones it leads.
 *  - experiment (E1 to E6, shared/planning/experiment.ts), against the parent line the session
 *    plans (parent.ts): E1 carries the parent's and grandparent's intent word for word; E2's cells
 *    use the parent's segments and channels; E4's cost, with what the parent has committed, stays
 *    under the cap the parent plan's S2 recorded, and its round is numbered from the line's committed
 *    rounds, its round cap never above the first round's; E5 answers the parent's gates; E6 orders
 *    the cards. A rapid line's O4 names the parent the session plans.
 * Dates are compared with today's date in UTC.
 * Nothing here writes. Each check answers the answer to store, or why it is refused.
 */

export type CheckContext = PlanContext;

export type Checked = { answer: unknown } | { refused: string };

const issuesText = (issues: ReadonlyArray<v.BaseIssue<unknown>>): string =>
  issues.map((issue) => `${v.getDotPath(issue) ?? 'answer'}: ${issue.message}`).join('; ');

const parsed = <T>(schema: v.GenericSchema<unknown, T>, answer: unknown): T | Checked => {
  const result = v.safeParse(schema, answer);
  return result.success ? result.output : { refused: issuesText(result.issues) };
};

const isChecked = (value: unknown): value is Checked =>
  typeof value === 'object' && value !== null && ('refused' in value || 'answer' in value);

const pure =
  <T>(schema: v.GenericSchema<unknown, T>, problem: (answer: T) => string | null) =>
  async (_ctx: CheckContext, raw: unknown): Promise<Checked> => {
    const answer = parsed(schema, raw);
    if (isChecked(answer)) return answer;
    const why = problem(answer);
    return Promise.resolve(why === null ? { answer } : { refused: why });
  };

// A quote stored with the owner's message it was found in, or why it is refused; a proposal as it is.
const quoted = async (
  ctx: CheckContext,
  answer: { quote?: string | undefined; proposal?: string | undefined },
): Promise<StoredIntent | { refused: string }> => {
  if (answer.quote === undefined) {
    return answer.proposal === undefined ? {} : { proposal: answer.proposal };
  }
  const found = await findOwnerQuote(ctx, answer.quote);
  if ('missing' in found) {
    return {
      refused: `${missingText(found, { wrote: 'the owner wrote', speaker: 'the owner' })}; or send a proposal for them to approve instead`,
    };
  }
  return { quote: answer.quote, ...sourceOf(found) };
};

const checkIntent = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(IntentAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = intentProblem(answer);
  if (why !== null) return { refused: why };
  if (answer.quote === undefined) return { answer };
  const stored = await quoted(ctx, answer);
  return 'refused' in stored ? stored : { answer: stored };
};

const checkAreas = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(AreasAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why =
    areasProblem(answer) ??
    (await pathsProblem(
      ctx,
      answer.areas.flatMap((area) => (area.path === undefined ? [] : [area.path])),
    ));
  return why === null ? { answer } : { refused: why };
};

// A check that needs the standing answers or a read: `problem` answers why the answer is refused,
// or null.
const reading =
  <T>(
    schema: v.GenericSchema<unknown, T>,
    problem: (ctx: CheckContext, answer: T) => Promise<string | null>,
  ) =>
  async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
    const answer = parsed(schema, raw);
    if (isChecked(answer)) return answer;
    const why = await problem(ctx, answer);
    return why === null ? { answer } : { refused: why };
  };

const standing = <T>(schema: v.GenericSchema<unknown, T>, value: unknown): T | undefined => {
  const result = v.safeParse(schema, value);
  return result.success ? result.output : undefined;
};

// Why an owner named in O7 or O9 is refused: it must be the caller's agent or one it leads.
const ownersProblem = async (
  ctx: CheckContext,
  owners: ReadonlyArray<{ key: string; owner: number }>,
): Promise<string | null> => {
  const reports = new Set(
    (await delegateReach(ctx.userId, ctx.agentId)).targets.map((target) => target.agentId),
  );
  const stranger = owners.find(({ owner }) => owner !== ctx.agentId && !reports.has(owner));
  return stranger === undefined
    ? null
    : `${stranger.key}'s owner, agent ${stranger.owner}, is neither you (agent ${ctx.agentId}) nor an agent you lead: name one of those`;
};

const checkOverlap = reading(OverlapAnswerSchema, async (ctx, answer) =>
  overlapProblem(
    answer,
    (await overlapFlags(ctx)).map((flag) => flag.id),
  ),
);

const checkParked = reading(ParkedAnswerSchema, async (ctx, answer) => {
  const listed = await parkedFor(ctx);
  if ('unavailable' in listed) return listed.unavailable;
  return parkedProblem(
    answer,
    listed.entries.map((entry) => entry.heading),
  );
});

const checkSituation = reading(
  SituationAnswerSchema,
  async (ctx, answer) =>
    situationProblem(answer) ??
    pathsProblem(
      ctx,
      answer.items.flatMap((item) => (item.path === undefined ? [] : [item.path])),
    ),
);

const checkMission = reading(MissionAnswerSchema, async (ctx, answer) => {
  const why = missionProblem(answer);
  const parent = answer.parentPlanId ?? null;
  const line = ctx.parentPlanId ?? null;
  if (why === null && line !== null && parent !== line) {
    return `This session plans line ${ctx.lineKey ?? ''} of plan ${line}: parentPlanId is ${line}, with its intent carried word for word`;
  }
  if (why !== null || parent === null) return why;
  if (parent === ctx.planId) return 'A plan cannot be its own parent';
  const intents = await ancestorIntents(ctx.userId, parent);
  if (intents === null) return `Plan ${parent} does not exist`;
  const carried = (answer.carriedIntent ?? []).map(squeezed);
  const dropped = intents.find(({ intent }) => !carried.includes(squeezed(intent)));
  return dropped === undefined
    ? null
    : `Plan ${dropped.planId}'s intent is not carried word for word: copy it exactly into carriedIntent (only whitespace may differ): ${dropped.intent}`;
});

const checkSpikes = reading(SpikesAnswerSchema, async (ctx, answer) => {
  const unknowns = standing(UnknownsAnswerSchema, ctx.answered['R6']);
  const foundation = standing(FoundationAnswerSchema, ctx.answered['O6']);
  return (
    spikesProblem(answer, {
      unknowns: unknowns?.items?.length ?? 0,
      seams: unprovenSeams(foundation),
    }) ?? ownersProblem(ctx, answer.spikes)
  );
});

const checkApproach = reading(ApproachAnswerSchema, async (ctx, answer) => {
  const hard = standing(StoredHardToUndoSchema, ctx.answered['R5']);
  return Promise.resolve(approachProblem(answer, (hard?.items?.length ?? 0) > 0));
});

const checkCards = reading(CardsAnswerSchema, async (ctx, answer) => {
  const spikes = standing(SpikesAnswerSchema, ctx.answered['O7'])?.spikes ?? [];
  const marks = standing(ParkedAnswerSchema, ctx.answered['O2'])?.marks ?? [];
  const hard = standing(StoredHardToUndoSchema, ctx.answered['R5']);
  const why = cardsProblem(answer, {
    spikeKeys: spikes.map((spike) => spike.key),
    fired: marks.filter((mark) => mark.mark === 'fired').map((mark) => mark.entry),
    hardToUndo: hard?.items?.length ?? 0,
  });
  if (why !== null) return why;
  const paths = answer.cards.flatMap((card) =>
    card.touches.flatMap((touch) =>
      touch.path === undefined ? [] : [splitCitation(touch.path).path],
    ),
  );
  return (await ownersProblem(ctx, answer.cards)) ?? pathsProblem(ctx, [...new Set(paths)]);
});

const checkAcceptance = reading(AcceptanceAnswerSchema, async (ctx, answer) => {
  const cards = standing(CardsAnswerSchema, ctx.answered['O9'])?.cards ?? [];
  return Promise.resolve(
    acceptanceProblem(
      answer,
      cards.map((card) => card.key),
    ),
  );
});

// O12 picks from the lenses the hub shows (reads.ts lensesFor), worked out again here.
const checkCommand = reading(CommandAnswerSchema, async (ctx, answer) => {
  const cards = standing(CardsAnswerSchema, ctx.answered['O9'])?.cards ?? [];
  const offered = (await lensesFor(ctx)).map((entry) => entry.lens);
  return commandProblem(
    answer,
    cards.map((card) => card.key),
    offered,
  );
});

const NO_DOCS_WORKSPACE =
  'Your session is not in a project whose workspace is ready, so the docs cannot be checked: move to the project with change_project, or answer none with the reason';

const checkDocs = reading(DocsAnswerSchema, async (ctx, answer) => {
  const why = docsProblem(answer);
  if (why !== null || answer.owner === undefined) return why;
  const owned = await ownersProblem(ctx, [{ key: 'The docs card', owner: answer.owner }]);
  if (owned !== null) return owned;
  const docs = answer.docs ?? [];
  const found = await foundPaths(
    ctx,
    docs.map((doc) => doc.path),
  );
  if (found === null) return NO_DOCS_WORKSPACE;
  const missing = docs.filter((doc, index) => doc.change === 'update' && found[index] !== true);
  if (missing.length > 0) {
    return `Not in the project's workspace: ${missing.map((doc) => doc.path).join(', ')}. A doc to update exists, by its path from the repository root; one this plan adds is change "new"`;
  }
  const there = docs.find((doc, index) => doc.change === 'new' && found[index] === true);
  return there === undefined
    ? null
    : `${there.path} exists already: a doc that exists is change "update"`;
});

// S1: the goal's quote found in the owner's words (or a proposal, which waits on the owner) and a
// target date after today.
const checkGoalIntent = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(GoalIntentAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = goalIntentProblem(answer, todayOf());
  if (why !== null) return { refused: why };
  const stored = await quoted(ctx, answer);
  return 'refused' in stored ? stored : { answer: { ...stored, target: answer.target } };
};

// S2: the spend cap's quote found in the owner's words (or a proposal, which waits on the owner).
const checkConstraints = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(ConstraintsAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = constraintsProblem(answer);
  if (why !== null) return { refused: why };
  const stored = await quoted(ctx, answer.spendCap);
  return 'refused' in stored
    ? { refused: `spendCap.quote: ${stored.refused}` }
    : { answer: { ...answer, spendCap: { ...answer.spendCap, ...stored } } };
};

// S3 against the lessons the hub shows with it, worked out again here.
const checkEvidence = reading(EvidenceAnswerSchema, async (ctx, answer) =>
  evidenceProblem(
    answer,
    (await shownLessons(ctx.userId)).map((lesson) => lesson.id),
    todayOf(),
  ),
);

const checkGoalObjective = reading(ObjectiveMeasuresAnswerSchema, async (ctx, answer) =>
  Promise.resolve(
    goalObjectiveProblem(answer, {
      drive: standing(DriversAnswerSchema, ctx.answered['S4'])?.drive ?? null,
      goalBy: standing(StoredGoalSchema, ctx.answered['S1'])?.target.by ?? null,
      today: todayOf(),
    }),
  ),
);

const checkPositioning = reading(PositioningAnswerSchema, async (ctx, answer) =>
  Promise.resolve(positioningProblem(answer, standing(EvidenceAnswerSchema, ctx.answered['S3']))),
);

const checkLines = reading(
  LinesAnswerSchema,
  async (ctx, answer) =>
    linesProblem(answer, { childTypes, today: todayOf() }) ??
    ownersProblem(
      ctx,
      answer.lines.map((line) => ({ key: `Line ${line.key}`, owner: line.owner })),
    ),
);

// The parent line a child session plans, or why its answers cannot be checked against it.
const parentOf = async (ctx: CheckContext): Promise<ParentLine | string> => {
  if (ctx.parentPlanId === undefined || ctx.parentPlanId === null) {
    return 'This session plans no line of a parent plan: an experiment is opened with plan_start naming the parent plan and its line';
  }
  const found = await parentLineOf(ctx.userId, ctx.parentPlanId, ctx.lineKey ?? '');
  return 'missing' in found ? found.missing : found;
};

// E1: a question, and the parent's intent and its parent's carried word for word.
const checkLearn = reading(LearnAnswerSchema, async (ctx, answer) => {
  const why = learnProblem(answer);
  if (why !== null) return why;
  const parent = await parentOf(ctx);
  if (typeof parent === 'string') return parent;
  const intents = (await ancestorIntents(ctx.userId, parent.plan.id)) ?? [];
  const carried = answer.carriedIntent.map(squeezed);
  const dropped = intents.find(({ intent }) => !carried.includes(squeezed(intent)));
  return dropped === undefined
    ? null
    : `Plan ${dropped.planId}'s intent is not carried word for word: copy it exactly into carriedIntent (only whitespace may differ): ${dropped.intent}`;
});

const checkCells = reading(CellsAnswerSchema, async (ctx, answer) => {
  const parent = await parentOf(ctx);
  if (typeof parent === 'string') return parent;
  return cellsProblem(answer, await parentFacts(ctx.userId, parent));
});

const checkMeasurement = pure(MeasurementAnswerSchema, measurementProblem);

/*
 * E4: the cost with what the parent has committed stays under the cap its S2 recorded, and the
 * round is numbered: one more than the line's committed rounds. The line's round cap is the one its
 * first round set; a later round may lower it and never raise it, and a round past it is stored
 * with its round so the session files it for the owner (sessions.ts recordAnswer).
 */
const checkDecisionRule = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(DecisionRuleAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const parent = await parentOf(ctx);
  if (typeof parent === 'string') return { refused: parent };
  const costWhy = costProblem(answer, await parentFacts(ctx.userId, parent));
  if (costWhy !== null) return { refused: costWhy };
  const rounds = await lineRounds(ctx.userId, parent);
  const cap = rounds[0]?.roundCap;
  if (cap !== undefined && answer.roundCap > cap) {
    return {
      refused: `Line ${parent.line.key}'s round cap is ${cap}, set by its first round: a later round may lower it, never raise it; a round past it goes to the owner`,
    };
  }
  const stored: StoredDecisionRule = {
    ...answer,
    round: rounds.length + 1,
    lineCap: cap ?? answer.roundCap,
  };
  return { answer: stored };
};

const checkApprovals = reading(ApprovalsAnswerSchema, async (ctx, answer) => {
  const parent = await parentOf(ctx);
  if (typeof parent === 'string') return parent;
  const cells = standing(CellsAnswerSchema, ctx.answered['E2'])?.cells ?? [];
  return (
    approvalsProblem(answer, {
      cells: cells.map((cell) => cell.key),
      parent: await parentFacts(ctx.userId, parent),
    }) ??
    ownersProblem(
      ctx,
      answer.approvals.map((approval) => ({
        key: `Approval ${approval.key}`,
        owner: approval.owner,
      })),
    )
  );
});

const checkRoundCards = reading(RoundCardsAnswerSchema, async (ctx, answer) => {
  const cells = standing(CellsAnswerSchema, ctx.answered['E2'])?.cells ?? [];
  const approvals = standing(ApprovalsAnswerSchema, ctx.answered['E5'])?.approvals ?? [];
  return (
    roundCardsProblem(answer, { cells: cells.map((cell) => cell.key), approvals }) ??
    ownersProblem(
      ctx,
      answer.cards.map((card) => ({ key: `Card ${card.key}`, owner: card.owner })),
    )
  );
});

const CHECKS: Record<CheckKind, (ctx: CheckContext, raw: unknown) => Promise<Checked>> = {
  shape: async (_ctx, raw) => Promise.resolve({ answer: raw }),
  objective: pure(ObjectiveAnswerSchema, objectiveProblem),
  intent: checkIntent,
  areas: checkAreas,
  hardToUndo: pure(HardToUndoAnswerSchema, hardToUndoProblem),
  unknowns: pure(UnknownsAnswerSchema, unknownsProblem),
  overlap: checkOverlap,
  parked: checkParked,
  situation: checkSituation,
  mission: checkMission,
  measures: pure(MeasuresAnswerSchema, measuresProblem),
  foundation: pure(FoundationAnswerSchema, foundationProblem),
  spikes: checkSpikes,
  approach: checkApproach,
  cards: checkCards,
  acceptance: checkAcceptance,
  support: pure(SupportAnswerSchema, supportProblem),
  command: checkCommand,
  docs: checkDocs,
  goalIntent: checkGoalIntent,
  constraints: checkConstraints,
  evidence: checkEvidence,
  drivers: pure(DriversAnswerSchema, driversProblem),
  goalObjective: checkGoalObjective,
  positioning: checkPositioning,
  lines: checkLines,
  learn: checkLearn,
  cells: checkCells,
  measurement: checkMeasurement,
  decisionRule: checkDecisionRule,
  approvals: checkApprovals,
  roundCards: checkRoundCards,
};

// The question's shape, then its check.
export const checkAnswer = async (
  ctx: CheckContext,
  question: Question,
  raw: unknown,
): Promise<Checked> => {
  const shaped = v.safeParse(question.schema, raw);
  if (!shaped.success) return { refused: issuesText(shaped.issues) };
  return CHECKS[question.check](ctx, shaped.output);
};
