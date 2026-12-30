import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import { QUOTE_MAX_CHARACTERS } from '../../../../shared/validation/Reaction';
import type { ReactionTargetKind } from '../../../../shared/validation/Reaction';
import { cutCodePoints } from '../../cutCodePoints';
import { loadRedactor } from '../../secrets';
import type { Redactor } from '../../secrets';
import { ReactionError } from './errors';

const READ_POINTS = 1000;

const ASSISTANT_TEXT_SQL = `SELECT "type",
    left((
      SELECT string_agg("block"->>'text', E'\\n\\n' ORDER BY "position")
      FROM json_array_elements(
        CASE WHEN json_typeof("payload"->'message'->'content') = 'array'
          THEN "payload"->'message'->'content' ELSE '[]'::json END
      ) WITH ORDINALITY AS "blocks"("block", "position")
      WHERE "block"->>'type' = 'text'
    ), $3::int) AS "text"
  FROM "sessionMessages"
  WHERE "sessionId" = $1 AND "subpath" = '' AND "uuid" = $2
    AND "type" IN ('user', 'assistant', 'attachment')`;

const noSuchTarget: Record<ReactionTargetKind, string> = {
  message: 'No such message in this session',
  image: 'No such image in this session',
  file: 'No such file in this session',
};

const notReactable = (what: string): ReactionError =>
  new ReactionError(`${what} can't be reacted to`, 'invalid', 'notReactable');

const quoteOf = (redactor: Redactor, raw: string): string => {
  const scrubbed = redactor.cut(raw, READ_POINTS);
  const collapsed = cutCodePoints(scrubbed.replace(/\s+/gu, ' ').trim(), QUOTE_MAX_CHARACTERS);
  const wasCut = collapsed.cut || cutCodePoints(raw, READ_POINTS).cut;
  return wasCut ? `${collapsed.text}…` : collapsed.text;
};

const messageQuote = async (
  sessionId: string,
  targetId: string,
  redactor: Redactor,
): Promise<string> => {
  const [row] = await sequelize.query<{ type: string; text: string | null }>(ASSISTANT_TEXT_SQL, {
    bind: [sessionId, targetId, READ_POINTS + redactor.reach + 1],
    type: QueryTypes.SELECT,
  });
  if (row === undefined) throw new ReactionError(noSuchTarget.message, 'notFound');
  if (row.type !== 'assistant') throw notReactable('Only what the agent said');
  if (row.text === null || row.text.trim() === '') throw notReactable('A message with no text');
  return quoteOf(redactor, row.text);
};

const sharedName = async (
  table: 'sessionImages' | 'sessionFiles',
  sessionId: string,
  targetId: string,
  kind: ReactionTargetKind,
): Promise<string> => {
  const [row] = await sequelize.query<{ name: string }>(
    `SELECT "name" FROM "${table}"
      WHERE "id" = $1 AND "sessionId" = $2 AND "source" = 'agent'`,
    { bind: [targetId, sessionId], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new ReactionError(noSuchTarget[kind], 'notFound');
  return row.name;
};

export const quoteOfTarget = async (
  userId: number,
  sessionId: string,
  kind: ReactionTargetKind,
  targetId: string,
): Promise<string> => {
  const redactor = await loadRedactor(userId);
  if (kind === 'message') return messageQuote(sessionId, targetId, redactor);
  const table = kind === 'image' ? 'sessionImages' : 'sessionFiles';
  return quoteOf(redactor, await sharedName(table, sessionId, targetId, kind));
};
