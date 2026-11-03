import { realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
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
  objectiveProblem,
  unknownsProblem,
} from '../../../shared/planning/checks';
import type { CheckKind, Question } from '../../../shared/planning/sequences';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import { launchCwd } from '../projects/launch';
import { userWords } from '../sessions/transcript';

/*
 * The checks a planning answer runs before it is recorded (shared/planning/sequences.ts names each
 * question's check). Every answer is first parsed against its question's shape; then the check of
 * its kind runs, the pure ones from shared/planning/checks.ts, and these two that look outside the
 * answer:
 *  - intent (R3): a quote must be the owner's own words, found in a message the owner wrote in one
 *    of this user's sessions (a stored user message with no sending session that the hub did not
 *    wrap as its own, read without the rules and notes the hub appended, as a transcript shows it).
 *    Whitespace may differ; nothing else may. The answer is stored with that message's id.
 *  - areas (R4): every path must exist in the workspace of the caller's session's project, resolved
 *    inside it (a path whose real location is outside the workspace counts as missing).
 * Nothing here writes. Each check answers the answer to store, or why it is refused.
 */

export interface CheckContext {
  userId: number;
  // the caller's run, whose project the paths are looked up in
  sessionId: string;
}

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

// The texts of a stored user message, as the transcript reads them; null for an entry that is not
// a message someone typed (meta entries, side chains, tool results).
const textsOf = (payload: Record<string, unknown>): Array<unknown> | null => {
  if (payload['isMeta'] === true || payload['isSidechain'] === true) return null;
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

// The most recent messages a search reads; a quote whose rarest word is in more messages than this
// is matched against the newest of them only.
const QUOTE_CANDIDATES = 500;

// The longest run of the quote with nothing JSON escapes in it, which the stored text holds
// verbatim when the quote is there: a cheap filter before each message is read whole.
const filterOf = (quote: string): string =>
  quote
    .split(/[\s"\\]+/)
    .reduce((longest, token) => (token.length > longest.length ? token : longest), '')
    .replace(/[\\%_]/g, (character) => `\\${character}`);

// The id of the newest message of the owner's that holds the quote, or null.
export const findOwnerQuote = async (userId: number, quote: string): Promise<number | null> => {
  const wanted = squeezed(quote);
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
    const words = userWords(texts);
    if (!words.fromHub && squeezed(words.text).includes(wanted)) return row.id;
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

// The workspace of the caller's session's project, or null when it has no project or the
// project's workspace is not ready.
const workspaceOf = async (ctx: CheckContext): Promise<string | null> => {
  const session = await Session.findOne({
    attributes: ['projectId'],
    where: { id: ctx.sessionId, userId: ctx.userId },
  });
  if (session?.projectId === null || session?.projectId === undefined) return null;
  const project = await Project.findOne({ where: { id: session.projectId, userId: ctx.userId } });
  return project === null ? null : launchCwd(project);
};

const existsInside = async (root: string, path: string): Promise<boolean> => {
  try {
    const real = await realpath(join(root, path));
    return real === root || real.startsWith(`${root}${sep}`);
  } catch {
    return false;
  }
};

const checkAreas = async (ctx: CheckContext, raw: unknown): Promise<Checked> => {
  const answer = parsed(AreasAnswerSchema, raw);
  if (isChecked(answer)) return answer;
  const why = areasProblem(answer);
  if (why !== null) return { refused: why };
  const paths = answer.areas.flatMap((area) => (area.path === undefined ? [] : [area.path]));
  if (paths.length === 0) return { answer };
  const workspace = await workspaceOf(ctx);
  if (workspace === null) {
    return {
      refused:
        'Your session is not in a project whose workspace is ready, so no path can be checked: move to the project with change_project, or name the areas as systems',
    };
  }
  const root = await realpath(workspace);
  const found = await Promise.all(paths.map(async (path) => existsInside(root, path)));
  const missing = paths.filter((_, index) => found[index] !== true);
  return missing.length === 0
    ? { answer }
    : {
        refused: `Not in the project's workspace: ${missing.join(', ')}. Paths are relative to the repository root`,
      };
};

const CHECKS: Record<CheckKind, (ctx: CheckContext, raw: unknown) => Promise<Checked>> = {
  shape: async (_ctx, raw) => Promise.resolve({ answer: raw }),
  objective: pure(ObjectiveAnswerSchema, objectiveProblem),
  intent: checkIntent,
  areas: checkAreas,
  hardToUndo: pure(HardToUndoAnswerSchema, hardToUndoProblem),
  unknowns: pure(UnknownsAnswerSchema, unknownsProblem),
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
