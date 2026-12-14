import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { rulingLineText } from '../sessions/hubMessage';
import type { RulingLine } from '../sessions/hubMessage';
import { ownerTypedWords } from '../sessions/ownerWords';
import { storedCte } from '../sessions/transcriptSql';
import { MESSAGE_TEXTS_SQL } from './feed';
import { answerTextOf, QUESTION_RESULTS_SQL } from './feedQuestions';

export const RULINGS_TOTAL_CHARACTERS = 40_000;
export const RULING_MAX_CHARACTERS = 2_000;

export interface Rulings {
  lines: Array<RulingLine>;
  omitted: number;
}

interface RulingRow {
  id: string;
  timestamp: string;
  origin: unknown;
  compact: unknown;
  texts: Array<unknown> | null;
  answers: Array<unknown> | null;
}

const RULINGS_SQL = `
WITH ${storedCte(`"type" = 'user' AND "fromSessionId" IS NULL AND "id" <= $2`)}
SELECT "id", "timestamp", "payload"->'origin' AS "origin",
  "payload"->'isCompactSummary' AS "compact",
  ${MESSAGE_TEXTS_SQL} AS "texts",
  ${QUESTION_RESULTS_SQL} AS "answers"
FROM "stored"
ORDER BY "id"`;

const cutAtLimit = (text: string): string => {
  const characters = [...text.trim()];
  return characters.length <= RULING_MAX_CHARACTERS
    ? characters.join('')
    : `${characters.slice(0, RULING_MAX_CHARACTERS).join('')} [${characters.length - RULING_MAX_CHARACTERS} more characters cut]`;
};

const textsOf = (row: RulingRow): Array<string> => {
  const answers = (row.answers ?? []).flatMap((result) => answerTextOf(result) ?? []);
  if (answers.length > 0) return answers;
  const words = ownerTypedWords(
    { origin: row.origin, isCompactSummary: row.compact },
    row.texts ?? [],
  );
  if (words === null || words.merged) return [];
  const typed = words.blocks.join('\n\n');
  return typed.trim() === '' ? [] : [typed];
};

const rulingsOfSession = async (sessionId: string, upTo: number): Promise<Array<RulingLine>> => {
  const rows = await sequelize.query<RulingRow>(RULINGS_SQL, {
    bind: [sessionId, upTo],
    type: QueryTypes.SELECT,
  });
  return rows.flatMap((row) =>
    textsOf(row).map((text) => ({ sessionId, at: row.timestamp, text: cutAtLimit(text) })),
  );
};

export const boundRulings = (
  all: ReadonlyArray<RulingLine>,
  totalCharacters = RULINGS_TOTAL_CHARACTERS,
): Rulings => {
  let used = 0;
  let firstKept = all.length;
  while (firstKept > 0) {
    const next = all[firstKept - 1];
    if (next === undefined) break;
    used += rulingLineText(next).length + 1;
    if (used > totalCharacters) break;
    firstKept -= 1;
  }
  return { lines: all.slice(firstKept), omitted: firstKept };
};

export const rulingsOf = async (cursors: ReadonlyMap<string, number>): Promise<Rulings> => {
  const perSession = await Promise.all(
    [...cursors].map(async ([sessionId, upTo]) => rulingsOfSession(sessionId, upTo)),
  );
  const ordered = perSession
    .flat()
    .toSorted(
      (left, right) =>
        left.at.localeCompare(right.at) || left.sessionId.localeCompare(right.sessionId),
    );
  return boundRulings(ordered);
};
