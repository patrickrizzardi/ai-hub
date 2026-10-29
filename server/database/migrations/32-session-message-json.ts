import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Stores a transcript entry's payload as `json`, the text exactly as written, instead of `jsonb`,
 * which keeps a parsed form and hands objects back with their keys reordered (shortest key first,
 * then bytewise). On resume the CLI sends the stored transcript back to the API, and the model
 * reads a tool call's `input` as text: `{"file_path","old_string","new_string"}` coming back as
 * `{"file_path","new_string","old_string"}` is a different prompt, so the prompt cache missed from
 * the first multi-key tool call onwards and a resume wrote most of the conversation into the cache
 * again. Measured on a throwaway hub: with `json` both resumes read the whole conversation.
 *
 * Rows stored before this migration keep the order jsonb gave them; the cast cannot recover the
 * original. That is consistent for an old conversation: every later resume sends those entries in
 * the same reordered form, so what an old conversation has cached since its first resume keeps
 * reading. Only entries written from now on keep their own order.
 *
 * Changing the type rewrites the table and holds an exclusive lock while it does, so it takes as
 * long as the whole sessionMessages table takes to copy. Its indexes do not involve payload and are
 * rebuilt with it. Both directions are idempotent: a column already of the target type is left
 * alone.
 */

const retype = async (target: 'json' | 'jsonb', transaction: Transaction): Promise<void> => {
  const [rows] = await sequelize.query(
    `SELECT data_type FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'sessionMessages'
       AND column_name = 'payload'`,
    { transaction },
  );
  const [column] = rows as Array<{ data_type: string }>;
  if (column === undefined) throw new Error('sessionMessages.payload is missing');
  if (column.data_type === target) return;
  await sequelize.query(
    `ALTER TABLE "sessionMessages" ALTER COLUMN "payload" TYPE ${target} USING "payload"::${target}`,
    { transaction },
  );
};

export const up = async (transaction: Transaction): Promise<void> => retype('json', transaction);

// Back to jsonb: entries written meanwhile lose their key order again, as everything did before.
export const down = async (transaction: Transaction): Promise<void> => retype('jsonb', transaction);
