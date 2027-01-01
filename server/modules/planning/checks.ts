import * as v from 'valibot';
import { issuesText } from '../validation/issueText';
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
  ranBeforeKeysOf,
  SituationAnswerSchema,
  situationProblem,
  SpikesAnswerSchema,
  spikesProblem,
  SupportAnswerSchema,
  supportProblem,
  unprovenSeams,
  pathsOverlap,
  commitProblem,
} from '../../../shared/planning/rapid';
import {
  citeProblem,
  foundIn,
  ownerAnswerOf,
  ownerTyped,
  pathsNamed,
  ProbeAnswerSchema,
  probeProblem,
  ReviewAnswerSchema,
  storedProbe,
  typedAnswers,
} from '../../../shared/planning/brainstorm';
import type { StoredProbe } from '../../../shared/planning/brainstorm';
import type { CardsAnswer } from '../../../shared/planning/rapid';
import { DocsAnswerSchema, docsProblem } from '../../../shared/planning/docs';
import { parkedLabel } from '../../../shared/planning/ledger';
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
import { lineRounds, openLine, parentFacts, parentLineOf, shownLessons } from './parent';
import { PlanningError } from './errors';
import { notRapidLine } from './lineage';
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
import { readRanBefore } from './ranBefore';
import {
  ApproachAnswerSchema,
  approachProblem,
  ownerNotesOf,
  plannerAnswer,
} from '../../../shared/planning/checkpoint';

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
 *  - brainstorm (B1 to B6 and the bank, shared/planning/brainstorm.ts): a quote is found as R3's
 *    is, or in an earlier brainstorm answer the owner typed on its card; a probe's quote carries the
 *    planner's challenge, which is long enough and not the owner's words said back; a challenge
 *    alone is taken only while the probe waits for it after the owner answered on its card.
 *  - what the brainstorm made checkable downstream: R3 and S1 refuse a proposal while B1 or B2
 *    stands in the owner's typed words (quote them, from their messages or those answers); O5's and
 *    S5's measures of effectiveness cite the owner's B3 words, O11's ownerOutOfScope their B4
 *    words, and O11's and S2's ownerConstraints their B5 words, each found word for word, at least
 *    one required while that probe stands in the owner's words and none allowed while it does not;
 *    an O9 card touching a path the owner's B4 answer names (anything shaped a/b) is refused; and an
 *    O7 spike the owner asked for quotes their note on the unknowns and spikes card.
 *  - review (O14, S8, E8): a rapid draft must pass the commit's checks across answers first, so the
 *    owner never reviews a draft that cannot commit.
 * Dates are compared with today's date in UTC.
 * Nothing here writes. Each check answers the answer to store, or why it is refused.
 */

export type CheckContext = PlanContext;

export type Checked = { answer: unknown } | { refused: string };

const parsed = <T>(schema: v.GenericSchema<unknown, T>, answer: unknown): T | Checked => {
  const result = v.safeParse(schema, answer);
  return result.success ? result.output : { refused: issuesText(result.issues, 'answer') };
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

// A quote stored with the owner's message it was found in (or the brainstorm answer the owner typed
// it on), or why it is refused; a proposal as it is.
const quoted = async (
  ctx: CheckContext,
  answer: { quote?: string | undefined; proposal?: string | undefined },
): Promise<StoredIntent | { refused: string }> => {
  if (answer.quote === undefined) {
    return answer.proposal === undefined ? {} : { proposal: answer.proposal };
  }
  const { quote } = answer;
  const typed = typedAnswers(ctx.answered).find(
    (typedAnswer) => typedAnswer.form === 'ownerNote' && foundIn(typedAnswer.words, quote),
  );
  if (typed !== undefined) return { quote, fromKey: typed.key };
  const found = await findOwnerQuote(ctx, answer.quote);
  if ('missing' in found) {
    return {
      refused: `${missingText(found, { wrote: 'the owner wrote', speaker: 'the owner' })}; or send a proposal for them to approve instead`,
    };
  }
  return { quote: answer.quote, ...sourceOf(found) };
};

// Why a proposed intent or mission is refused: the owner answered B1 or B2 in words they typed, so
// the intent quotes them.
const ignoredOwner = (ctx: CheckContext, proposal: string | undefined): string | null => {
  if (proposal === undefined) return null;
  const typed = ['B1', 'B2']
    .map((key) => ownerAnswerOf(ctx.answered, key))
    .filter((found) => ownerTyped(found));
  return typed.length === 0
    ? null
    : `The owner answered ${typed.map((found) => found?.key ?? '').join(' and ')} in their own words: quote them (the brainstorm answers below, or a message of theirs) instead of proposing: ${typed.map((found) => `${found?.key ?? ''}: "${found?.words ?? ''}"`).join('; ')}`;
};

// A brainstorm probe or bank question (see the header).
const checkProbe = async (
  ctx: CheckContext,
  raw: unknown,
  question: Question,
): Promise<Checked> => {
  const answer = parsed(ProbeAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const pending = storedProbe(ctx.states?.[question.key]?.answer);
  const why = probeProblem(answer, {
    bank: question.optional === true,
    pending: ctx.states?.[question.key]?.status === 'reopened' ? pending : null,
  });
  if (why !== null) return { refused: why };
  if (
    answer.quote === undefined &&
    answer.proposal === undefined &&
    answer.ask === undefined &&
    answer.opinion === undefined
  ) {
    // the challenge alone, on the owner's answer the probe holds
    const { pendingChallenge: _waited, ...owned } = pending ?? {};
    return { answer: { ...owned, challenge: answer.challenge } };
  }
  if (answer.quote !== undefined) {
    const stored = await quoted(ctx, { quote: answer.quote });
    if ('refused' in stored) return stored;
    const { quote: _quote, ...source } = stored;
    const probe: StoredProbe = {
      form: 'quote',
      words: answer.quote,
      ...source,
      ...(answer.challenge === undefined ? {} : { challenge: answer.challenge }),
    };
    return { answer: probe };
  }
  if (answer.proposal !== undefined) {
    return { answer: { sent: 'proposal', draft: answer.proposal } satisfies StoredProbe };
  }
  if (answer.opinion !== undefined) {
    return { answer: { sent: 'opinion', draft: answer.opinion } satisfies StoredProbe };
  }
  return { answer: { sent: 'ask' } satisfies StoredProbe };
};

// The owner's review of the whole draft: a rapid draft passes the commit's checks first.
const checkReview = async (
  ctx: CheckContext,
  raw: unknown,
  question: Question,
): Promise<Checked> => {
  const answer = parsed(ReviewAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  if (question.sequence !== 'rapid') return Promise.resolve({ answer });
  const problem = commitProblem(ctx.answered);
  return problem === null
    ? { answer }
    : {
        refused: `the draft cannot commit as it stands, so it does not go to the owner: ${problem.why}. Revisit ${problem.key} with plan_revisit and answer it again`,
      };
};

const checkIntent = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(IntentAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = intentProblem(answer) ?? ignoredOwner(ctx, answer.proposal);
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
      answer.areas.flatMap((area) =>
        area.path === undefined ? [] : [{ path: area.path, new: area.new }],
      ),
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
  return parkedProblem(answer, listed.entries.map(parkedLabel));
});

const checkSituation = reading(
  SituationAnswerSchema,
  async (ctx, answer) =>
    situationProblem(answer) ??
    pathsProblem(
      ctx,
      answer.items.flatMap((item) =>
        item.path === undefined ? [] : [{ path: item.path, new: item.new }],
      ),
    ),
);

const lineClosed = async (
  ctx: CheckContext,
  parent: number,
  lineKey: string,
): Promise<string | null> => {
  try {
    const { line } = await openLine({ userId: ctx.userId, agentId: ctx.agentId }, parent, lineKey);
    return line.childType === 'rapid' ? null : notRapidLine(parent, line);
  } catch (error) {
    if (error instanceof PlanningError) return error.message;
    throw error;
  }
};

const checkMission = reading(MissionAnswerSchema, async (ctx, answer) => {
  const why = missionProblem(answer);
  if (why !== null) return why;
  const parent = answer.parentPlanId ?? null;
  const sessionParent = ctx.parentPlanId ?? null;
  if (sessionParent !== null && (parent !== sessionParent || answer.lineKey !== ctx.lineKey)) {
    return `This session plans line ${ctx.lineKey ?? ''} of plan ${sessionParent}: parentPlanId is ${sessionParent} and lineKey is ${ctx.lineKey ?? ''}, with its intent carried word for word`;
  }
  if (parent === null) return null;
  if (parent === ctx.planId) return 'A plan cannot be its own parent';
  if (sessionParent === null) {
    const closed = await lineClosed(ctx, parent, answer.lineKey ?? '');
    if (closed !== null) return closed;
  }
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
      ownerNotes: ownerNotesOf(ctx.states?.['O7']?.answer),
    }) ?? ownersProblem(ctx, answer.spikes)
  );
});

const checkApproach = pure(ApproachAnswerSchema, approachProblem);

// Why a card is refused for touching what the owner's B4 answer (out of scope) names.
const outOfScopeProblem = (ctx: CheckContext, answer: CardsAnswer): string | null => {
  const b4 = ownerAnswerOf(ctx.answered, 'B4') ?? null;
  const ruled = b4 === null ? [] : pathsNamed(b4.words);
  for (const card of answer.cards) {
    for (const touch of card.touches) {
      const path = touch.path === undefined ? null : splitCitation(touch.path).path;
      const hit = path === null ? undefined : ruled.find((named) => pathsOverlap(path, named));
      if (hit !== undefined) {
        return `Card ${card.key} touches ${path ?? ''}, which the owner's B4 answer rules out of scope ("${b4?.words ?? ''}"): drop it from the card, or ask the owner and answer B4 again in a new session`;
      }
    }
  }
  return null;
};

const checkCards = reading(CardsAnswerSchema, async (ctx, answer) => {
  const scoped = outOfScopeProblem(ctx, answer);
  if (scoped !== null) return scoped;
  const spikes = standing(SpikesAnswerSchema, plannerAnswer(ctx.answered['O7']))?.spikes ?? [];
  const marks = standing(ParkedAnswerSchema, ctx.answered['O2'])?.marks ?? [];
  const hard = standing(StoredHardToUndoSchema, ctx.answered['R5']);
  const why = cardsProblem(answer, {
    spikeKeys: spikes.map((spike) => spike.key),
    fired: marks.filter((mark) => mark.mark === 'fired').map((mark) => mark.entry),
    hardToUndo: hard?.items?.length ?? 0,
  });
  if (why !== null) return why;
  const ranBefore = await readRanBefore(ctx, answer.cards);
  if ('problem' in ranBefore) return ranBefore.problem;
  const paths = answer.cards.flatMap((card) =>
    card.touches.flatMap((touch) =>
      touch.path === undefined ? [] : [{ path: splitCitation(touch.path).path, new: touch.new }],
    ),
  );
  return (await ownersProblem(ctx, answer.cards)) ?? pathsProblem(ctx, paths);
});

const checkAcceptance = reading(AcceptanceAnswerSchema, async (ctx, answer) => {
  const cards = standing(CardsAnswerSchema, ctx.answered['O9'])?.cards ?? [];
  return Promise.resolve(
    acceptanceProblem(
      answer,
      cards.map((card) => card.key),
      ranBeforeKeysOf(cards),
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
  const why = goalIntentProblem(answer, todayOf()) ?? ignoredOwner(ctx, answer.proposal);
  if (why !== null) return { refused: why };
  const stored = await quoted(ctx, answer);
  return 'refused' in stored ? stored : { answer: { ...stored, target: answer.target } };
};

// S2: the spend cap's quote found in the owner's words (or a proposal, which waits on the owner).
const checkConstraints = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(ConstraintsAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why =
    constraintsProblem(answer) ??
    citeProblem(ctx.answered, 'B5', answer.ownerConstraints ?? [], 'ownerConstraints');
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
    }) ??
      citeProblem(
        ctx.answered,
        'B3',
        answer.effectiveness.flatMap((measure) => measure.owner ?? []),
        'effectiveness[].owner',
      ),
  ),
);

// O5: the measures, a measure of effectiveness citing the owner's B3 words.
const checkMeasures = reading(MeasuresAnswerSchema, async (ctx, answer) => {
  const cited = answer.measures.flatMap((measure) => measure.owner ?? []);
  const performance = answer.measures.find(
    (measure) => measure.kind === 'performance' && (measure.owner ?? []).length > 0,
  );
  return Promise.resolve(
    measuresProblem(answer) ??
      (performance === undefined
        ? null
        : "owner goes on a measure of effectiveness: the owner's B3 answer says how they will know the goal was hit") ??
      citeProblem(ctx.answered, 'B3', cited, 'measures[].owner'),
  );
});

// O11: the support, citing the owner's B4 and B5 words.
const checkSupport = reading(SupportAnswerSchema, async (ctx, answer) =>
  Promise.resolve(
    supportProblem(answer) ??
      citeProblem(ctx.answered, 'B4', answer.ownerOutOfScope ?? [], 'ownerOutOfScope') ??
      citeProblem(ctx.answered, 'B5', answer.ownerConstraints ?? [], 'ownerConstraints'),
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

const CHECKS: Record<
  CheckKind,
  (ctx: CheckContext, raw: unknown, question: Question) => Promise<Checked>
> = {
  shape: async (_ctx, raw) => Promise.resolve({ answer: raw }),
  probe: checkProbe,
  review: checkReview,
  objective: pure(ObjectiveAnswerSchema, objectiveProblem),
  intent: checkIntent,
  areas: checkAreas,
  hardToUndo: pure(HardToUndoAnswerSchema, hardToUndoProblem),
  unknowns: pure(UnknownsAnswerSchema, unknownsProblem),
  overlap: checkOverlap,
  parked: checkParked,
  situation: checkSituation,
  mission: checkMission,
  measures: checkMeasures,
  foundation: pure(FoundationAnswerSchema, foundationProblem),
  spikes: checkSpikes,
  approach: checkApproach,
  cards: checkCards,
  acceptance: checkAcceptance,
  support: checkSupport,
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
  if (!shaped.success) return { refused: issuesText(shaped.issues, 'answer') };
  return CHECKS[question.check](ctx, shaped.output, question);
};
