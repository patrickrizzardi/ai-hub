import type pg from 'pg';
import type {
  Column,
  Definition,
  RowsDiff,
  Structure,
  Table,
  TableRows,
} from './rehearsal-verdict';

/*
 * The two halves of a snapshot of the public schema, taken before and after a migration and
 * compared by rehearsal-verdict.ts:
 *  - the structure, from the catalog: every table's columns (type, nullability, default) and the
 *    key its rows are matched on, every constraint, every index no constraint owns (with whether it
 *    is valid), every user trigger and every function, each with Postgres's own printed definition;
 *  - the rows, kept on the server: a temporary table holding, for every row of every table, the
 *    row's key and a hash of each column's value. compareRows matches the rows of two such tables on
 *    their key, so it can say which table lost or gained rows and, for each column present on both
 *    sides, in how many rows the value changed. No row ever comes back to the script; only counts do.
 *
 * Both run on one session (a temporary table lives on the connection that made it), which must be
 * a connection to the scratch database, never the real one: captureRows writes the temporary table.
 * prepareSession fixes the settings the text form of a value depends on (time zone, date, interval
 * and float formats, bytea output), so the same value hashes the same both times.
 *
 * A row's key is its primary key, else the first unique index on plain columns; a row with a NULL
 * in its key is counted but not matched. A table with no such key, or whose key changed, is compared
 * by its row count alone (TableRows.compared). Each value is hashed from its text form with
 * hashtextextended (64 bits), so a changed value could pass only through a hash collision.
 */

// A query on the snapshot's session: the rows it returned.
export type Query = <R extends object>(sql: string, params?: Array<unknown>) => Promise<Array<R>>;

// The Query of a pg client.
export const queryOn =
  (client: pg.Client): Query =>
  async <R extends object>(sql: string, params: Array<unknown> = []): Promise<Array<R>> =>
    (await client.query<R>(sql, params)).rows;

const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

export const prepareSession = async (query: Query): Promise<void> => {
  await query(
    `SET TimeZone TO 'UTC'; SET DateStyle TO 'ISO, YMD'; SET IntervalStyle TO 'postgres';
     SET extra_float_digits TO 3; SET bytea_output TO 'hex'`,
  );
};

const TABLE_FILTER = `n."nspname" = 'public' AND r."relkind" IN ('r', 'p')`;

export const captureStructure = async (query: Query): Promise<Structure> => {
  // one at a time: they share one connection
  const tableRows = await query<{ table: string }>(
    `SELECT r."relname" AS "table" FROM "pg_class" AS r
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
       WHERE ${TABLE_FILTER}`,
  );
  const columnRows = await query<{ table: string; column: string } & Column>(
    `SELECT r."relname" AS "table", a."attname" AS "column",
              format_type(a."atttypid", a."atttypmod") AS "type", a."attnotnull" AS "notNull",
              pg_get_expr(d."adbin", d."adrelid") AS "default"
       FROM "pg_class" AS r JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
         JOIN "pg_attribute" AS a ON a."attrelid" = r."oid" AND a."attnum" > 0 AND NOT a."attisdropped"
         LEFT JOIN "pg_attrdef" AS d ON d."adrelid" = r."oid" AND d."adnum" = a."attnum"
       WHERE ${TABLE_FILTER}
       ORDER BY r."relname", a."attnum"`,
  );
  // unique indexes on plain columns, the primary key first, then by name
  const keyRows = await query<{ table: string; columns: Array<string> }>(
    `SELECT r."relname" AS "table",
              array_agg(a."attname"::text ORDER BY k."ord") AS "columns"
       FROM "pg_index" AS i JOIN "pg_class" AS r ON r."oid" = i."indrelid"
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
         JOIN "pg_class" AS ic ON ic."oid" = i."indexrelid"
         CROSS JOIN LATERAL unnest(i."indkey"::int2[]) WITH ORDINALITY AS k("attnum", "ord")
         JOIN "pg_attribute" AS a ON a."attrelid" = r."oid" AND a."attnum" = k."attnum"
       WHERE ${TABLE_FILTER} AND i."indisunique" AND i."indisvalid"
         AND i."indpred" IS NULL AND i."indexprs" IS NULL
       GROUP BY r."relname", i."indisprimary", ic."relname"
       ORDER BY r."relname", i."indisprimary" DESC, ic."relname"`,
  );
  const constraintRows = await query<Definition & { name: string }>(
    `SELECT r."relname" AS "table", c."conname" AS "name",
              pg_get_constraintdef(c."oid") AS "definition"
       FROM "pg_constraint" AS c JOIN "pg_class" AS r ON r."oid" = c."conrelid"
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
       WHERE ${TABLE_FILTER}`,
  );
  const indexRows = await query<Definition & { name: string; valid: boolean }>(
    `SELECT r."relname" AS "table", ic."relname" AS "name",
              pg_get_indexdef(i."indexrelid") AS "definition", i."indisvalid" AS "valid"
       FROM "pg_index" AS i JOIN "pg_class" AS r ON r."oid" = i."indrelid"
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
         JOIN "pg_class" AS ic ON ic."oid" = i."indexrelid"
       WHERE ${TABLE_FILTER} AND NOT EXISTS (
         SELECT 1 FROM "pg_constraint" AS c
         WHERE c."conindid" = i."indexrelid" AND c."conrelid" = i."indrelid"
           AND c."contype" IN ('p', 'u', 'x'))`,
  );
  const triggerRows = await query<Definition & { name: string }>(
    `SELECT r."relname" AS "table", t."tgname" AS "name",
              pg_get_triggerdef(t."oid") AS "definition"
       FROM "pg_trigger" AS t JOIN "pg_class" AS r ON r."oid" = t."tgrelid"
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
       WHERE ${TABLE_FILTER} AND NOT t."tgisinternal"`,
  );
  // functions and procedures of the schema, not those an extension owns
  const functionRows = await query<{ signature: string; definition: string }>(
    `SELECT p."oid"::regprocedure::text AS "signature", pg_get_functiondef(p."oid") AS "definition"
       FROM "pg_proc" AS p JOIN "pg_namespace" AS n ON n."oid" = p."pronamespace"
       WHERE n."nspname" = 'public' AND p."prokind" IN ('f', 'p')
         AND NOT EXISTS (SELECT 1 FROM "pg_depend" AS d
                         WHERE d."objid" = p."oid" AND d."deptype" = 'e')`,
  );

  const columns = new Map<string, Record<string, Column>>(tableRows.map((row) => [row.table, {}]));
  for (const { table, column, type, notNull, default: fallback } of columnRows) {
    const list = columns.get(table);
    if (list !== undefined) list[column] = { type, notNull, default: fallback };
  }
  const keys = new Map<string, Array<string>>();
  for (const { table, columns: keyColumns } of keyRows) {
    if (!keys.has(table)) keys.set(table, keyColumns);
  }
  const tables: Record<string, Table> = {};
  for (const [table, list] of [...columns].toSorted(([a], [b]) => a.localeCompare(b))) {
    tables[table] = { columns: list, key: keys.get(table) ?? [] };
  }
  const byKey = <R extends { table: string; name: string }, V>(
    rows: Array<R>,
    value: (row: R) => V,
  ): Record<string, V> =>
    Object.fromEntries(
      rows
        .map((row) => [`${row.table}.${row.name}`, value(row)] as const)
        .toSorted(([a], [b]) => a.localeCompare(b)),
    );
  return {
    tables,
    constraints: byKey(constraintRows, ({ table, definition }) => ({ table, definition })),
    indexes: byKey(indexRows, ({ table, definition, valid }) => ({ table, definition, valid })),
    triggers: byKey(triggerRows, ({ table, definition }) => ({ table, definition })),
    functions: Object.fromEntries(
      functionRows
        .map((row) => [row.signature, row.definition] as const)
        .toSorted(([a], [b]) => a.localeCompare(b)),
    ),
  };
};

// Temporary table names are ours (a fixed prefix and a counter), never taken from input.
const assertTempName = (name: string): void => {
  if (!/^rehearsal_rows_[a-z0-9_]+$/.test(name)) {
    throw new Error(`Not a snapshot table name: "${name}"`);
  }
};

// One SELECT of a table's rows as (table, key, hashes): see the header.
const rowsOf = (table: string, { columns, key }: Table): string => {
  const names = Object.keys(columns);
  const keyText =
    key.length === 0
      ? 'NULL::text'
      : `CASE WHEN ${key.map((column) => `t.${ident(column)} IS NULL`).join(' OR ')} THEN NULL
         ELSE ROW(${key.map((column) => `t.${ident(column)}`).join(', ')})::text END`;
  const hashes =
    names.length === 0
      ? `'{}'::jsonb`
      : `jsonb_object(ARRAY[${names.map(literal).join(', ')}]::text[],
           ARRAY[${names.map((column) => `hashtextextended(t.${ident(column)}::text, 0)::text`).join(', ')}]::text[])`;
  return `SELECT ${literal(table)}::text AS "tbl", ${keyText} AS "k", ${hashes} AS "h"
          FROM "public".${ident(table)} AS t`;
};

// Writes every row's key and column hashes into the temporary table `name` (see the header).
export const captureRows = async (
  query: Query,
  structure: Structure,
  name: string,
): Promise<void> => {
  assertTempName(name);
  const selects = Object.entries(structure.tables).map(([table, shape]) => rowsOf(table, shape));
  await query(`DROP TABLE IF EXISTS pg_temp.${ident(name)}`);
  await query(
    selects.length === 0
      ? `CREATE TEMPORARY TABLE ${ident(name)} ("tbl" text, "k" text, "h" jsonb)`
      : `CREATE TEMPORARY TABLE ${ident(name)} AS ${selects.join('\nUNION ALL\n')}`,
  );
  // autovacuum never analyzes a temporary table; the planner needs its size for the joins below
  await query(`ANALYZE ${ident(name)}`);
};

// Rows per table in the captureRows table `name`.
export const countRows = async (query: Query, name: string): Promise<Map<string, number>> => {
  assertTempName(name);
  const rows = await query<{ tbl: string; n: number }>(
    `SELECT "tbl", count(*)::int AS "n" FROM ${ident(name)} GROUP BY "tbl"`,
  );
  return new Map(rows.map((row) => [row.tbl, row.n]));
};

export const dropRows = async (query: Query, name: string): Promise<void> => {
  assertTempName(name);
  await query(`DROP TABLE IF EXISTS pg_temp.${ident(name)}`);
};

const sameKey = (a: Table | undefined, b: Table | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  a.key.length > 0 &&
  a.key.length === b.key.length &&
  a.key.every((column, i) => b.key[i] === column);

// What happened to the rows of each table of `before`, from two captureRows tables.
export const compareRows = async (
  query: Query,
  [beforeName, before]: [name: string, structure: Structure],
  [afterName, after]: [name: string, structure: Structure],
): Promise<RowsDiff> => {
  assertTempName(beforeName);
  assertTempName(afterName);
  const b = ident(beforeName);
  const a = ident(afterName);
  const countsBefore = await query<{ tbl: string; total: number; unkeyed: number }>(
    `SELECT "tbl", count(*)::int AS "total", count(*) FILTER (WHERE "k" IS NULL)::int AS "unkeyed"
       FROM ${b} GROUP BY "tbl"`,
  );
  const countsAfter = await query<{ tbl: string; total: number; unkeyed: number }>(
    `SELECT "tbl", count(*)::int AS "total", count(*) FILTER (WHERE "k" IS NULL)::int AS "unkeyed"
       FROM ${a} GROUP BY "tbl"`,
  );
  const lost = await query<{ tbl: string; n: number }>(
    `SELECT x."tbl", count(*)::int AS "n" FROM ${b} AS x
       WHERE x."k" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ${a} AS y WHERE y."tbl" = x."tbl" AND y."k" = x."k")
       GROUP BY x."tbl"`,
  );
  const gained = await query<{ tbl: string; n: number }>(
    `SELECT y."tbl", count(*)::int AS "n" FROM ${a} AS y
       WHERE y."k" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ${b} AS x WHERE x."tbl" = y."tbl" AND x."k" = y."k")
       GROUP BY y."tbl"`,
  );
  const changed = await query<{ tbl: string; column: string; n: number }>(
    `SELECT x."tbl", e."key" AS "column", count(*)::int AS "n"
       FROM ${b} AS x JOIN ${a} AS y ON y."tbl" = x."tbl" AND y."k" = x."k"
         CROSS JOIN LATERAL jsonb_each(x."h") AS e
       WHERE y."h" ? e."key" AND (y."h" -> e."key") IS DISTINCT FROM e."value"
       GROUP BY x."tbl", e."key"`,
  );
  const tally = <R extends { tbl: string }>(rows: Array<R>): Map<string, R> =>
    new Map(rows.map((row) => [row.tbl, row]));
  const was = tally(countsBefore);
  const now = tally(countsAfter);
  const lostBy = tally(lost);
  const gainedBy = tally(gained);
  const diff: Record<string, TableRows> = {};
  for (const table of Object.keys(before.tables)) {
    const total = was.get(table)?.total ?? 0;
    const totalAfter = table in after.tables ? (now.get(table)?.total ?? 0) : 0;
    if (sameKey(before.tables[table], after.tables[table])) {
      const unkeyed = was.get(table)?.unkeyed ?? 0;
      const unkeyedAfter = now.get(table)?.unkeyed ?? 0;
      diff[table] = {
        before: total,
        after: totalAfter,
        lost: (lostBy.get(table)?.n ?? 0) + Math.max(0, unkeyed - unkeyedAfter),
        gained: (gainedBy.get(table)?.n ?? 0) + Math.max(0, unkeyedAfter - unkeyed),
        changed: Object.fromEntries(
          changed.filter((row) => row.tbl === table).map((row) => [row.column, row.n]),
        ),
        compared: true,
      };
    } else {
      diff[table] = {
        before: total,
        after: totalAfter,
        lost: Math.max(0, total - totalAfter),
        gained: Math.max(0, totalAfter - total),
        changed: {},
        compared: false,
      };
    }
  }
  return diff;
};
