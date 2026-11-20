import type pg from 'pg';
import type {
  Column,
  Constraint,
  Definition,
  RowsDiff,
  Sequence,
  SequenceColumn,
  Structure,
  Table,
  TableRows,
  Trigger,
} from './rehearsal-verdict';

/*
 * The two halves of a snapshot of the public schema, taken before and after a migration and
 * compared by rehearsal-verdict.ts:
 *  - the structure, from the catalog: every table's columns (type, nullability, default), the key
 *    its rows are matched on, whether it is unlogged and its row level security; every constraint
 *    with the firing state of the triggers that enforce it, every index no constraint owns (with
 *    whether it is valid), every user trigger with whether it fires, and every function, each with
 *    Postgres's own printed definition; and every sequence with where it stands, its step, the
 *    column it is owned by, and every integer column it belongs to (that one and each whose default
 *    draws from it, owned or not, through the dependency Postgres records for a default's nextval)
 *    with that column's highest value;
 *  - the rows, kept on the server: a temporary table holding, for every row of every table, the
 *    row's key and a hash of each column's value. compareRows matches the rows of two such tables on
 *    the key the table had before, so it can say which table lost or gained rows and, for each column
 *    present on both sides, in how many rows the value changed. No row ever comes back to the
 *    script; only counts do.
 *
 * Both run on one session (a temporary table lives on the connection that made it), which must be
 * a connection to the scratch database, never the real one: capture writes the temporary table.
 * prepareSession fixes the settings the text form of a value depends on (time zone, date, interval
 * and float formats, bytea output) and the one the SQL written here is read under (string
 * escapes), so the same value hashes the same both times.
 *
 * A row's key is its primary key, else the first unique index on plain columns; a row with a NULL
 * in its key is counted but not matched, so its values are not compared (TableRows.unkeyed says how
 * many). The rows after a migration are matched on the key the
 * table had before it, as long as every column of that key still exists, so a migration that
 * changes a table's key is still compared row by row. A table with no key before, or whose key lost
 * a column, is compared by its row count alone (TableRows.compared false), which the verdict fails
 * when the table held rows. Each value is hashed from its text form with hashtextextended
 * (64 bits), so a changed value could pass only through a hash collision.
 */

// A query on the snapshot's session: the rows it returned.
export type Query = <R extends object>(sql: string, params?: Array<unknown>) => Promise<Array<R>>;

// The Query of a pg client.
export const queryOn =
  (client: pg.Client): Query =>
  async <R extends object>(sql: string, params: Array<unknown> = []): Promise<Array<R>> =>
    (await client.query<R>(sql, params)).rows;

const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;
// An escape string constant, read the same whatever standard_conforming_strings says.
const literal = (text: string): string =>
  `E'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;

export const prepareSession = async (query: Query): Promise<void> => {
  await query(
    `SET TimeZone TO 'UTC'; SET DateStyle TO 'ISO, YMD'; SET IntervalStyle TO 'postgres';
     SET extra_float_digits TO 3; SET bytea_output TO 'hex'; SET standard_conforming_strings TO on`,
  );
};

const TABLE_FILTER = `n."nspname" = 'public' AND r."relkind" IN ('r', 'p')`;

// A trigger's tgenabled, in words.
const TRIGGER_STATE = `CASE t."tgenabled" WHEN 'O' THEN 'enabled' WHEN 'D' THEN 'disabled'
  WHEN 'R' THEN 'replica only' WHEN 'A' THEN 'always' ELSE t."tgenabled"::text END`;

// Where each sequence of `names` stands. Names come from the catalog and are quoted; a sequence is
// read, never advanced.
const sequenceStates = async (
  query: Query,
  names: Array<string>,
): Promise<Map<string, { last: string; called: boolean }>> => {
  if (names.length === 0) return new Map();
  const rows = await query<{ name: string; last: string; called: boolean }>(
    names
      .map(
        (name) => `SELECT ${literal(name)}::text AS "name", s."last_value"::text AS "last",
                     s."is_called" AS "called"
                   FROM "public".${ident(name)} AS s`,
      )
      .join('\nUNION ALL\n'),
  );
  return new Map(rows.map((row) => [row.name, row]));
};

// A sequence and an integer column it belongs to; owned when the sequence is owned by it.
interface Binding {
  sequence: string;
  table: string;
  column: string;
  owned: boolean;
}

// The highest value of each binding's column (the lowest when its sequence counts down), keyed
// "sequence table.column". Names come from the catalog and are quoted.
const columnExtremes = async (
  query: Query,
  bindings: Array<Binding & { descending: boolean }>,
): Promise<Map<string, string | null>> => {
  if (bindings.length === 0) return new Map();
  const rows = await query<{ key: string; extreme: string | null }>(
    bindings
      .map(
        ({ sequence, table, column, descending }) =>
          `SELECT ${literal(`${sequence} ${table}.${column}`)}::text AS "key",
             (SELECT ${descending ? 'min' : 'max'}(o.${ident(column)})::text
                FROM "public".${ident(table)} AS o) AS "extreme"`,
      )
      .join('\nUNION ALL\n'),
  );
  return new Map(rows.map((row) => [row.key, row.extreme]));
};

const captureStructure = async (query: Query): Promise<Structure> => {
  // one at a time: they share one connection
  const tableRows = await query<{ table: string; persistence: string; rowSecurity: string }>(
    `SELECT r."relname" AS "table",
            CASE r."relpersistence" WHEN 'u' THEN 'unlogged' ELSE 'permanent' END AS "persistence",
            CASE WHEN NOT r."relrowsecurity" THEN 'off' WHEN r."relforcerowsecurity" THEN 'on, forced'
                 ELSE 'on' END AS "rowSecurity"
       FROM "pg_class" AS r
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
  // with the firing state of the triggers that enforce each one, which live on both tables of a
  // foreign key and which DISABLE TRIGGER ALL switches off. NOT NULL (contype 'n') is left out:
  // Postgres 18 stores it as a pg_constraint row too, but it is judged as the column's notNull,
  // so keeping the row would count a dropped or relaxed column a second time.
  const constraintRows = await query<Constraint & { name: string }>(
    `SELECT r."relname" AS "table", c."conname" AS "name",
              pg_get_constraintdef(c."oid") AS "definition",
              coalesce((SELECT string_agg(DISTINCT tr."relname" || ' ' || ${TRIGGER_STATE}, ', '
                                          ORDER BY tr."relname" || ' ' || ${TRIGGER_STATE})
                        FROM "pg_trigger" AS t JOIN "pg_class" AS tr ON tr."oid" = t."tgrelid"
                        WHERE t."tgconstraint" = c."oid"), '') AS "triggers"
       FROM "pg_constraint" AS c JOIN "pg_class" AS r ON r."oid" = c."conrelid"
         JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
       WHERE ${TABLE_FILTER} AND c."contype" <> 'n'`,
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
  const triggerRows = await query<Trigger & { name: string }>(
    `SELECT r."relname" AS "table", t."tgname" AS "name",
              pg_get_triggerdef(t."oid") AS "definition", ${TRIGGER_STATE} AS "enabled"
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
  const sequenceRows = await query<{ name: string; increment: string }>(
    `SELECT s."relname" AS "name", q."seqincrement"::text AS "increment"
       FROM "pg_class" AS s JOIN "pg_namespace" AS n ON n."oid" = s."relnamespace"
         JOIN "pg_sequence" AS q ON q."seqrelid" = s."oid"
       WHERE n."nspname" = 'public' AND s."relkind" = 'S'`,
  );
  // the integer columns of public tables each sequence belongs to: the one it is owned by (the
  // sequence depends on the column, automatically for a serial or OWNED BY, internally for an
  // identity), and every one whose default draws from it (the default depends on the sequence,
  // which Postgres records for nextval('name'::regclass), the form it stores nextval('name') in)
  const bindingRows = await query<Binding>(
    `SELECT s."relname" AS "sequence", r."relname" AS "table", a."attname" AS "column", b."owned"
       FROM (SELECT d."objid" AS "seq", d."refobjid" AS "rel", d."refobjsubid" AS "attnum",
                    true AS "owned"
               FROM "pg_depend" AS d
               WHERE d."classid" = 'pg_class'::regclass AND d."refclassid" = 'pg_class'::regclass
                 AND d."refobjsubid" > 0 AND d."deptype" IN ('a', 'i')
             UNION ALL
             SELECT d."refobjid", ad."adrelid", ad."adnum", false
               FROM "pg_depend" AS d JOIN "pg_attrdef" AS ad ON ad."oid" = d."objid"
               WHERE d."classid" = 'pg_attrdef'::regclass AND d."refclassid" = 'pg_class'::regclass
                 AND d."refobjsubid" = 0) AS b
         JOIN "pg_class" AS s ON s."oid" = b."seq" AND s."relkind" = 'S'
         JOIN "pg_namespace" AS sn ON sn."oid" = s."relnamespace" AND sn."nspname" = 'public'
         JOIN "pg_class" AS r ON r."oid" = b."rel"
         JOIN "pg_namespace" AS rn ON rn."oid" = r."relnamespace" AND rn."nspname" = 'public'
         JOIN "pg_attribute" AS a ON a."attrelid" = r."oid" AND a."attnum" = b."attnum"
           AND NOT a."attisdropped"
       WHERE a."atttypid" IN ('smallint'::regtype, 'integer'::regtype, 'bigint'::regtype)`,
  );
  const states = await sequenceStates(
    query,
    sequenceRows.map(({ name }) => name),
  );
  const increments = new Map(sequenceRows.map(({ name, increment }) => [name, increment]));
  const extremes = await columnExtremes(
    query,
    bindingRows.map((binding) => ({
      ...binding,
      descending: BigInt(increments.get(binding.sequence) ?? '1') < 0n,
    })),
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
  for (const { table, persistence, rowSecurity } of tableRows.toSorted((a, b) =>
    a.table.localeCompare(b.table),
  )) {
    tables[table] = {
      columns: columns.get(table) ?? {},
      key: keys.get(table) ?? [],
      persistence,
      rowSecurity,
    };
  }
  const sorted = <V>(entries: Array<readonly [string, V]>): Record<string, V> =>
    Object.fromEntries(entries.toSorted(([a], [b]) => a.localeCompare(b)));
  const byKey = <R extends { table: string; name: string }, V>(
    rows: Array<R>,
    value: (row: R) => V,
  ): Record<string, V> =>
    sorted(rows.map((row) => [`${row.table}.${row.name}`, value(row)] as const));
  const sequences = sorted(
    sequenceRows.map(({ name, increment }) => {
      const state = states.get(name);
      const last = BigInt(state?.last ?? '0');
      // a sequence that has handed out nothing (or was reset with is_called false) stands one step
      // before the value it hands out next
      const position = state?.called === true ? last : last - BigInt(increment);
      const mine = bindingRows.filter((binding) => binding.sequence === name);
      const owner = mine.find((binding) => binding.owned);
      // a serial's column is both owned and drawn from: one entry per column
      const bound = new Map<string, SequenceColumn>();
      for (const { table, column } of mine) {
        const extreme = extremes.get(`${name} ${table}.${column}`) ?? null;
        bound.set(`${table}.${column}`, { table, column, extreme });
      }
      return [
        name,
        {
          position: position.toString(),
          increment,
          ownedBy: owner === undefined ? null : { table: owner.table, column: owner.column },
          columns: [...bound.entries()]
            .toSorted(([a], [b]) => a.localeCompare(b))
            .map(([, entry]) => entry),
        } satisfies Sequence,
      ] as const;
    }),
  );
  return {
    tables,
    constraints: byKey(constraintRows, ({ table, definition, triggers }) => ({
      table,
      definition,
      triggers,
    })),
    indexes: byKey(indexRows, ({ table, definition, valid }) => ({ table, definition, valid })),
    triggers: byKey(triggerRows, ({ table, definition, enabled }) => ({
      table,
      definition,
      enabled,
    })),
    functions: sorted(functionRows.map((row) => [row.signature, row.definition] as const)),
    sequences,
  };
};

// Temporary table names are ours (a fixed prefix and a counter), never taken from input.
const assertTempName = (name: string): void => {
  if (!/^rehearsal_rows_[a-z0-9_]+$/.test(name)) {
    throw new Error(`Not a snapshot table name: "${name}"`);
  }
};

// The key the rows of `current` are matched on against `previous`: the key the table had before,
// when it had one and every column of it still exists; null when the rows cannot be matched.
const matchKey = (
  previous: Table | undefined,
  current: Table | undefined,
): ReadonlyArray<string> | null => {
  if (previous === undefined || current === undefined || previous.key.length === 0) return null;
  return previous.key.every((column) => column in current.columns) ? previous.key : null;
};

// A row's key as text, NULL when any of its columns is NULL (or when there is no key).
const keyText = (key: ReadonlyArray<string> | null): string =>
  key === null || key.length === 0
    ? 'NULL::text'
    : `CASE WHEN ${key.map((column) => `t.${ident(column)} IS NULL`).join(' OR ')} THEN NULL
         ELSE ROW(${key.map((column) => `t.${ident(column)}`).join(', ')})::text END`;

/*
 * One SELECT of a table's rows as (table, key, previous key, hashes): "k" on the table's own key,
 * which the next comparison matches against, and "k0" on the key of the capture before, which this
 * one is compared with.
 */
const rowsOf = (table: string, shape: Table, previousKey: ReadonlyArray<string> | null): string => {
  const names = Object.keys(shape.columns);
  const hashes =
    names.length === 0
      ? `'{}'::jsonb`
      : `jsonb_object(ARRAY[${names.map(literal).join(', ')}]::text[],
           ARRAY[${names.map((column) => `hashtextextended(t.${ident(column)}::text, 0)::text`).join(', ')}]::text[])`;
  return `SELECT ${literal(table)}::text AS "tbl", ${keyText(shape.key)} AS "k",
                 ${keyText(previousKey)} AS "k0", ${hashes} AS "h"
          FROM "public".${ident(table)} AS t`;
};

// A snapshot: its structure, and the temporary table holding its rows.
export interface Capture {
  rows: string;
  structure: Structure;
  // the structure of the capture this one is compared with, whose keys its rows carry as "k0"
  previous: Structure | null;
}

// Snapshots the database into the temporary table `name`, its rows also keyed for comparison with
// `previous` (the capture before the migration), when there is one (see the header).
export const capture = async (
  query: Query,
  name: string,
  previous: Capture | null,
): Promise<Capture> => {
  assertTempName(name);
  const structure = await captureStructure(query);
  const selects = Object.entries(structure.tables).map(([table, shape]) =>
    rowsOf(table, shape, matchKey(previous?.structure.tables[table], shape)),
  );
  await query(`DROP TABLE IF EXISTS pg_temp.${ident(name)}`);
  await query(
    selects.length === 0
      ? `CREATE TEMPORARY TABLE ${ident(name)} ("tbl" text, "k" text, "k0" text, "h" jsonb)`
      : `CREATE TEMPORARY TABLE ${ident(name)} AS ${selects.join('\nUNION ALL\n')}`,
  );
  // autovacuum never analyzes a temporary table; the planner needs its size for the joins below
  await query(`ANALYZE ${ident(name)}`);
  return { rows: name, structure, previous: previous?.structure ?? null };
};

// Rows per table in a capture.
export const countRows = async (query: Query, of: Capture): Promise<Map<string, number>> => {
  assertTempName(of.rows);
  const rows = await query<{ tbl: string; n: number }>(
    `SELECT "tbl", count(*)::int AS "n" FROM ${ident(of.rows)} GROUP BY "tbl"`,
  );
  return new Map(rows.map((row) => [row.tbl, row.n]));
};

export const dropRows = async (query: Query, of: Capture): Promise<void> => {
  assertTempName(of.rows);
  await query(`DROP TABLE IF EXISTS pg_temp.${ident(of.rows)}`);
};

// What happened to the rows of each table of `before`, from two captures, `after` taken with
// `before` as its previous.
export const compareRows = async (
  query: Query,
  before: Capture,
  after: Capture,
): Promise<RowsDiff> => {
  if (after.previous !== before.structure) {
    throw new Error('The capture after a migration was not keyed against the capture before it');
  }
  assertTempName(before.rows);
  assertTempName(after.rows);
  const b = ident(before.rows);
  const a = ident(after.rows);
  const countsBefore = await query<{ tbl: string; total: number; unkeyed: number }>(
    `SELECT "tbl", count(*)::int AS "total", count(*) FILTER (WHERE "k" IS NULL)::int AS "unkeyed"
       FROM ${b} GROUP BY "tbl"`,
  );
  const countsAfter = await query<{ tbl: string; total: number; unkeyed: number }>(
    `SELECT "tbl", count(*)::int AS "total", count(*) FILTER (WHERE "k0" IS NULL)::int AS "unkeyed"
       FROM ${a} GROUP BY "tbl"`,
  );
  const lost = await query<{ tbl: string; n: number }>(
    `SELECT x."tbl", count(*)::int AS "n" FROM ${b} AS x
       WHERE x."k" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ${a} AS y WHERE y."tbl" = x."tbl" AND y."k0" = x."k")
       GROUP BY x."tbl"`,
  );
  // rows with a key no row before had, and the second and later rows on a key one row before had
  // (a key that was widened lets several rows share the old one)
  const gained = await query<{ tbl: string; n: number }>(
    `SELECT y."tbl", (count(y."k0") - count(DISTINCT x."k"))::int AS "n"
       FROM ${a} AS y LEFT JOIN ${b} AS x ON x."tbl" = y."tbl" AND x."k" = y."k0"
       GROUP BY y."tbl"`,
  );
  const changed = await query<{ tbl: string; column: string; n: number }>(
    `SELECT x."tbl", e."key" AS "column", count(DISTINCT x."k")::int AS "n"
       FROM ${b} AS x JOIN ${a} AS y ON y."tbl" = x."tbl" AND y."k0" = x."k"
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
  for (const table of Object.keys(before.structure.tables)) {
    const total = was.get(table)?.total ?? 0;
    const current = after.structure.tables[table];
    const totalAfter = current === undefined ? 0 : (now.get(table)?.total ?? 0);
    if (matchKey(before.structure.tables[table], current) === null) {
      diff[table] = {
        before: total,
        after: totalAfter,
        lost: Math.max(0, total - totalAfter),
        gained: Math.max(0, totalAfter - total),
        changed: {},
        compared: false,
        unkeyed: 0,
      };
      continue;
    }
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
      unkeyed,
    };
  }
  return diff;
};
