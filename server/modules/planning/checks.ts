import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import {
  AreasAnswerSchema,
  HardToUndoAnswerSchema,
  IntentAnswerSchema,
  ObjectiveAnswerSchema,
  UnknownsAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import {
  areasProblem,
  hardToUndoProblem,
  intentProblem,
  MIN_QUOTE_WORDS,
  objectiveProblem,
  QUOTE_CANDIDATES,
  unknownsProblem,
  wordsIn,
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
import type { StoredCommand } from '../../../shared/planning/rapid';
import type { CheckKind, Question } from '../../../shared/planning/sequences';
import { sequelize } from '../../database/models';
import { delegateReach } from '../org/reach';
import { mergedRow, typedByOwner, userWords } from '../sessions/transcript';
import { ancestorIntents, findLeadQuote, overlapFlags, parkedFor, pathsProblem } from './reads';
import type { PlanContext } from './reads';

/*
 * The checks a planning answer runs before it is recorded (shared/planning/sequences.ts names each
 * question's check). Every answer is first parsed against its question's shape; then the check of
 * its kind runs, the pure ones from shared/planning/checks.ts and rapid.ts, and these that look
 * outside the answer (reads.ts):
 *  - intent (R3): a quote must be the owner's own words, found in one block of a message the owner
 *    typed in one of this user's sessions (a stored user message with no sending session, not a task
 *    notification or compaction summary (sessions/transcript.ts typedByOwner), read without the
 *    rules and notes the hub appended, as a transcript shows it, and without its blocks that the hub
 *    wrapped as its own or that are a task's notification (transcript.ts hubBlock)), on word
 *    boundaries. A row that merged several messages (an interrupt's carried ones, a resume's held
 *    ones) records one sender for all of them, so no quote counts from it (transcript.ts mergedRow). Whitespace may differ; nothing else may. The answer is stored with that message's
 *    id.
 *  - areas (R4), situation (O3) and cards (O9): every path must exist in the workspace of the
 *    caller's session's project, resolved inside it (a path whose real location is outside the
 *    workspace counts as missing).
 *  - overlap (O1) and parked (O2): the answer covers exactly what the hub shows with the question,
 *    worked out again as the answer is checked.
 *  - mission (O4): a parent plan is one of the user's plans, not this one, and its intent and its
 *    parent's are carried word for word (whitespace may differ).
 *  - spikes (O7) and cards (O9): each owner is the caller's agent or an agent it leads.
 *  - command (O12): each stop rule is quoted from a message the owner typed, or one a session of an
 *    agent that leads the caller sent into the caller's run, judged the same way.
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

const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim();

// The texts of a stored user message, as the transcript reads them; null for an entry the owner did
// not type (meta entries, side chains, task notifications, compaction summaries: typedByOwner).
const textsOf = (payload: Record<string, unknown>): Array<unknown> | null => {
  if (payload['isMeta'] === true || payload['isSidechain'] === true) return null;
  if (!typedByOwner(payload)) return null;
  return messageTexts(payload);
};

// The text blocks of a stored user message; null when it has no message content.
const messageTexts = (payload: Record<string, unknown>): Array<unknown> | null => {
  const { message } = payload;
  if (typeof message !== 'object' || message === null) return null;
  const { content } = message as Record<string, unknown>;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return null;
  return content.flatMap((block: unknown) =>
    typeof block === 'object' &&
    block !== null &&
    (block as Record<string, unknown>)['type'] === 'text'
      ? [(block as Record<string, unknown>)['text']]
      : [],
  );
};

// The longest run of the quote with nothing JSON escapes in it, which the stored text holds
// verbatim when the quote is there: a cheap filter before each message is read whole.
const filterOf = (quote: string): string =>
  quote
    .split(/[\s"\\]+/)
    .reduce((longest, token) => (token.length > longest.length ? token : longest), '')
    .replace(/[\\%_]/g, (character) => `\\${character}`);

/*
 * The blocks of a stored user message its sender typed, each without the hub's notes and squeezed:
 * none for a block the hub wrapped as its own or a task's notification (transcript.ts hubBlock), and
 * none at all for a row that merged several messages under the last one's sender (transcript.ts
 * mergedRow), so a quote counts only from a row that holds one message.
 */
const typedBlocks = (texts: Array<unknown>): Array<string> =>
  mergedRow(texts) ? [] : userWords(texts).typed.map(squeezed);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The quote as a pattern over squeezed text, starting and ending on word boundaries, so "plan the
// work" is not found inside "deplan the workers".
export const quotePattern = (quote: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escaped(squeezed(quote))}(?![\\p{L}\\p{N}])`, 'u');

// The id of the newest message the owner typed that holds the quote, or null.
export const findOwnerQuote = async (userId: number, quote: string): Promise<number | null> => {
  const wanted = quotePattern(quote);
  const rows = await sequelize.query<{ id: number; payload: Record<string, unknown> }>(
    `SELECT m."id", m."payload" FROM "sessionMessages" m
       JOIN "sessions" s ON s."id" = m."sessionId"
      WHERE s."userId" = :userId AND m."type" = 'user' AND m."subpath" = ''
        AND m."fromSessionId" IS NULL AND m."payload"::text LIKE :filter
      ORDER BY m."id" DESC
      LIMIT ${QUOTE_CANDIDATES}`,
    {
      replacements: { userId, filter: `%${filterOf(quote)}%` },
      type: QueryTypes.SELECT,
    },
  );
  for (const row of rows) {
    const texts = textsOf(row.payload);
    if (texts === null) continue;
    if (typedBlocks(texts).some((block) => wanted.test(block))) return row.id;
  }
  return null;
};

const checkIntent = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(IntentAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = intentProblem(answer);
  if (why !== null) return { refused: why };
  if (answer.quote === undefined) return { answer };
  const messageId = await findOwnerQuote(ctx.userId, answer.quote);
  if (messageId === null) {
    return {
      refused:
        'That quote is not in any message the owner wrote: copy their words exactly (only whitespace may differ), or send a proposal for them to approve instead',
    };
  }
  const stored: StoredIntent = { quote: answer.quote, messageId };
  return { answer: stored };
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
  const hard = standing(HardToUndoAnswerSchema, ctx.answered['R5']);
  return Promise.resolve(approachProblem(answer, (hard?.items?.length ?? 0) > 0));
});

const checkCards = reading(CardsAnswerSchema, async (ctx, answer) => {
  const spikes = standing(SpikesAnswerSchema, ctx.answered['O7'])?.spikes ?? [];
  const marks = standing(ParkedAnswerSchema, ctx.answered['O2'])?.marks ?? [];
  const why = cardsProblem(answer, {
    spikeKeys: spikes.map((spike) => spike.key),
    fired: marks.filter((mark) => mark.mark === 'fired').map((mark) => mark.entry),
  });
  if (why !== null) return why;
  const paths = answer.cards.flatMap((card) =>
    card.touches.flatMap((touch) => (touch.path === undefined ? [] : [touch.path])),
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

// The blocks of a stored user message a lead's session sent that the lead typed (typedBlocks: none
// from a row that merged a message held for the run while it was paused, or carried by an interrupt,
// with the lead's).
const leadWords = (payload: Record<string, unknown>): Array<string> => {
  if (payload['isMeta'] === true || payload['isSidechain'] === true) return [];
  const texts = messageTexts(payload);
  return texts === null ? [] : typedBlocks(texts);
};

const checkCommand = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(CommandAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = commandProblem(answer);
  if (why !== null) return { refused: why };
  const stopRules: StoredCommand['stopRules'] = [];
  for (const [index, rule] of answer.stopRules.entries()) {
    if (wordsIn(rule.quote) < MIN_QUOTE_WORDS) {
      return {
        refused: `Stop rule ${index + 1} needs at least ${MIN_QUOTE_WORDS} of the leader's words, copied exactly`,
      };
    }
    const pattern = quotePattern(rule.quote);
    const messageId =
      (await findOwnerQuote(ctx.userId, rule.quote)) ??
      (await findLeadQuote(ctx, (payload) =>
        leadWords(payload).some((block) => pattern.test(block)),
      ));
    if (messageId === null) {
      return {
        refused: `Stop rule ${index + 1} is not in any message the owner typed or your lead sent you: stop rules come from the leader, never the worker. Ask your lead for them and quote their words exactly (only whitespace may differ)`,
      };
    }
    stopRules.push({ quote: rule.quote, messageId });
  }
  const stored: StoredCommand = { ...answer, stopRules };
  return { answer: stored };
};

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
