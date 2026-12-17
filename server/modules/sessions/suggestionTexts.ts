import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { SuggestionTextsQuerySchema } from '../../../shared/validation/SuggestionTexts';
import type { SuggestionTexts } from '../../../shared/validation/SuggestionTexts';
import { loadRedactor } from '../secrets';
import { ownedSession, ownedSessionIds } from './sessions';
import { MESSAGE_TEXTS_SQL, storedCte } from './transcriptSql';
import { userWords } from './transcript';

const SQL = `
WITH ${storedCte('"fromSessionId" = $2::uuid', '"sessionId" = ANY($1::uuid[])')}
SELECT "sessionId", ${MESSAGE_TEXTS_SQL} AS "texts"
FROM "stored"
WHERE "type" = 'user'
  OR ("type" = 'attachment'
    AND "payload"->'attachment'->>'type' = 'queued_command'
    AND "payload"->'attachment'->>'commandMode' = 'prompt')
ORDER BY "sessionId", "id"`;

interface Row {
  sessionId: string;
  texts: Array<unknown> | null;
}

const hasWords = (texts: Array<unknown>): boolean =>
  texts.some((text) => typeof text === 'string' && text.trim() !== '');

const suggestionOf = (text: string): string => text.split('\n').slice(1).join('\n').trim();

export const findSuggestionTexts = async (
  userId: number,
  observerSessionId: string,
  input: unknown,
): Promise<SuggestionTexts> => {
  const observer = await ownedSession(userId, observerSessionId);
  const { targets } = v.parse(SuggestionTextsQuerySchema, input);
  const owned = await ownedSessionIds(userId, targets);
  const texts: SuggestionTexts['texts'] = Object.fromEntries(owned.map((id) => [id, []]));
  if (owned.length === 0) return { texts };
  const redactor = await loadRedactor(userId);
  const rows = await sequelize.query<Row>(SQL, {
    bind: [owned, observer.id],
    type: QueryTypes.SELECT,
  });
  for (const row of rows) {
    if (row.texts === null || !hasWords(row.texts)) continue;
    texts[row.sessionId]?.push(suggestionOf(redactor.text(userWords(row.texts).text)));
  }
  return { texts };
};
