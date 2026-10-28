import { Op } from 'sequelize';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import { renderHeader } from '../../../shared/utils/libraryText';
import { measureTokens } from '../claude/tokenMeter';

/*
 * Keeps headerTokens and contentTokens of rules and runbooks true. A count is null until it is
 * measured, and the database nulls it again when the text it was measured on changes (migration
 * 16). Measuring takes seconds (it boots a throwaway session), so a save does not wait for it:
 * the row is saved with null counts and measureRow fills them in. A count is written only where
 * the text is still the text that was measured, so a slow measurement of old text can never
 * store a count on text that has been edited since.
 */

export type LibraryTable = 'rules' | 'runbooks';

// Rules and runbooks share every column used here, so each helper picks the model by table and
// the rest is the same call.
const findRow = async (table: LibraryTable, id: number): Promise<Rule | Runbook | null> =>
  table === 'rules' ? Rule.findByPk(id) : Runbook.findByPk(id);

const findUnmeasuredIds = async (table: LibraryTable): Promise<Array<number>> => {
  const options = {
    attributes: ['id'],
    where: { [Op.or]: [{ headerTokens: null }, { contentTokens: null }] },
  };
  const rows = table === 'rules' ? await Rule.findAll(options) : await Runbook.findAll(options);
  return rows.map((row) => row.id);
};

// silent: a count is bookkeeping, not an edit, so the row's updatedAt stays put. Returns false
// when no row matched `where`, that is, when the text changed under the measurement.
const writeCount = async (
  table: LibraryTable,
  values: { headerTokens: number } | { contentTokens: number },
  where: { id: number; content: string } | { id: number; name: string; description: string },
): Promise<boolean> => {
  const options = { where, silent: true };
  const [count] =
    table === 'rules'
      ? await Rule.update(values, options)
      : await Runbook.update(values, options);
  return count === 1;
};

export const storeContentTokens = async (
  table: LibraryTable,
  id: number,
  content: string,
  tokens: number,
): Promise<boolean> => writeCount(table, { contentTokens: tokens }, { id, content });

export const storeHeaderTokens = async (
  table: LibraryTable,
  id: number,
  header: { name: string; description: string },
  tokens: number,
): Promise<boolean> =>
  // named, not spread: `header` can be a model instance, whose own fields are not columns
  writeCount(
    table,
    { headerTokens: tokens },
    { id, name: header.name, description: header.description },
  );

/*
 * Measures whichever of the row's two counts is null and stores them. A row that no longer exists,
 * or whose counts are both present, is left alone. Throws when the measurement itself fails; the
 * counts then stay null, and measureMissing picks the row up again.
 */
export const measureRow = async (table: LibraryTable, id: number): Promise<void> => {
  const row = await findRow(table, id);
  if (row === null) return;

  const needHeader = row.headerTokens === null;
  const needContent = row.contentTokens === null;
  if (!needHeader && !needContent) return;

  const [header = 0, content = 0] = await measureTokens([
    needHeader ? renderHeader(row) : '',
    needContent ? row.content : '',
  ]);
  if (needHeader) await storeHeaderTokens(table, id, row, header);
  if (needContent) await storeContentTokens(table, id, row.content, content);
};

// Starts measureRow without making the caller wait. A failure is logged, not thrown: the row stays
// unmeasured and measureMissing retries it.
export const measureSoon = (table: LibraryTable, id: number): void => {
  measureRow(table, id).catch((error: unknown) => {
    console.error(`Measuring ${table} ${id} failed`, error);
  });
};

/*
 * Measures every rule and runbook that still has a null count, one row at a time: each row boots
 * up to three throwaway sessions. For startup, to finish what a failed or interrupted measureSoon
 * left. Returns how many rows it measured; a row that fails is logged and skipped.
 */
export const measureMissing = async (): Promise<number> => {
  let measured = 0;
  for (const table of ['rules', 'runbooks'] as const) {
    for (const id of await findUnmeasuredIds(table)) {
      try {
        await measureRow(table, id);
        measured += 1;
      } catch (error) {
        console.error(`Measuring ${table} ${id} failed`, error);
      }
    }
  }
  return measured;
};
