import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { judgeStored } from '../planning/quotes';
import { loadRedactor } from '../secrets/userRedactor';
import { openingOf } from './openingMessage';
import { typedWords } from './transcript';

export const OWNER_WORDS_MESSAGES = 20;

export const OWNER_WORDS_MESSAGE_CHARACTERS = 1500;

export const OWNER_WORDS_TOTAL_CHARACTERS = 9000;

const CHAIN_DEPTH = 32;

const CHAIN_SQL = `
WITH RECURSIVE "chain" AS (
  SELECT "id", "parentSessionId", 0 AS "depth" FROM "sessions" WHERE "id" = $1 AND "userId" = $2
  UNION ALL
  SELECT "s"."id", "s"."parentSessionId", "c"."depth" + 1
    FROM "sessions" AS "s" JOIN "chain" AS "c" ON "s"."id" = "c"."parentSessionId"
   WHERE "s"."userId" = $2 AND "c"."depth" < ${CHAIN_DEPTH}
)
SELECT "id" FROM "chain"`;

const MESSAGES_SQL = `
SELECT "m"."payload" FROM "sessionMessages" AS "m"
 WHERE "m"."sessionId" = ANY($1::uuid[]) AND "m"."type" = 'user' AND "m"."subpath" = ''
   AND "m"."fromSessionId" IS NULL
   AND NOT jsonb_path_exists("m"."payload"::jsonb, '$.message.content[*] ? (@.type == "tool_result")')
 ORDER BY "m"."id" DESC
 LIMIT ${OWNER_WORDS_MESSAGES * 3}`;

export const recentOwnerWords = async (
  userId: number,
  sessionId: string,
): Promise<Array<string>> => {
  const chain = await sequelize.query<{ id: string }>(CHAIN_SQL, {
    bind: [sessionId, userId],
    type: QueryTypes.SELECT,
  });
  const chainIds = chain.map(({ id }) => id);
  if (chainIds.length === 0) return [];
  const rows = await sequelize.query<{ payload: Record<string, unknown> }>(MESSAGES_SQL, {
    bind: [chainIds],
    type: QueryTypes.SELECT,
  });
  const stored = rows.flatMap(({ payload }) => {
    const judged = judgeStored(payload);
    return judged === null || judged.merged ? [] : judged.blocks;
  });
  const opening = chainIds.flatMap((id) => {
    const message = openingOf(id);
    if (message === undefined || message.from !== null) return [];
    const typed = typedWords(message.blocks);
    return typed.merged ? [] : typed.blocks;
  });
  const redactor = await loadRedactor(userId);
  const newestFirst = [...opening.toReversed(), ...stored].filter((block) => block.trim() !== '');
  let budget = OWNER_WORDS_TOTAL_CHARACTERS;
  const kept: Array<string> = [];
  for (const block of newestFirst.slice(0, OWNER_WORDS_MESSAGES)) {
    const text = redactor.cut(block, OWNER_WORDS_MESSAGE_CHARACTERS);
    if (text.length > budget) break;
    budget -= text.length;
    kept.push(text);
  }
  return kept.toReversed();
};
