/*
 * The verdict on what one migration did to a database, from a snapshot taken before it and one
 * after (rehearsal-snapshot.ts takes them). Pure, no database, so every rule is tested on its own
 * (server/test/rehearsal-verdict.test.ts). The migration rehearsal (rehearse.ts) judges each pending
 * migration on the copy of the real database, one at a time, and the migration chain test judges
 * every migration on its seeded rows, both against the declarations of that migration's step
 * (migration-tests/step.ts), so a declaration covers only the migration that makes it.
 *
 * A failure, unless the step declares that very change:
 *  - a table gone (and every row it held, which rowLoss must declare as well);
 *  - a column dropped, retyped, made NOT NULL or made nullable;
 *  - a column that exists before and after holding a different value in any row that exists before
 *    and after (rows are matched on the table's key, so a value moving between rows counts);
 *  - rows lost: rows whose key is gone, so a delete followed by an insert of as many rows is a loss.
 *    A declared loss must name the exact count, and any other count fails;
 *  - a constraint, index (one no constraint owns), user trigger or function gone or redefined.
 * Always a failure: an index that was valid before and is not after.
 * Reported, never a failure: rows gained, and tables, columns, constraints, indexes, triggers and
 * functions added; a column default changed (existing rows keep their values); a declaration with
 * nothing to match.
 */

export interface Column {
  type: string;
  notNull: boolean;
  default: string | null;
}

export interface Table {
  columns: Readonly<Record<string, Column>>;
  // the columns rows are matched on: the primary key, else a unique index; empty when it has neither
  key: ReadonlyArray<string>;
}

// A constraint, index or trigger: the table it is on and its definition as Postgres prints it.
export interface Definition {
  table: string;
  definition: string;
}

export interface Structure {
  tables: Readonly<Record<string, Table>>;
  // keyed "table.name"
  constraints: Readonly<Record<string, Definition>>;
  indexes: Readonly<Record<string, Definition & { valid: boolean }>>;
  triggers: Readonly<Record<string, Definition>>;
  // keyed by signature, "name(argument types)"
  functions: Readonly<Record<string, string>>;
}

// What happened to the rows of one table that existed before the migration.
export interface TableRows {
  before: number;
  after: number;
  lost: number;
  gained: number;
  // column -> rows (present before and after) whose value in it changed; columns present before and
  // after only
  changed: Readonly<Record<string, number>>;
  // false when the rows could not be matched (no key, or a key that changed): lost and gained then
  // come from the counts alone and no value was compared
  compared: boolean;
}

export type RowsDiff = Readonly<Record<string, TableRows>>;

// What a migration's step says the migration changes on purpose, each with the reason.
export interface Declarations {
  // table -> the exact number of rows the migration removes from it
  rowLoss?: Readonly<Record<string, { rows: number; reason: string }>>;
  declares?: {
    tables?: Readonly<Record<string, string>>;
    // "table.column": dropped, retyped, nullability changed, or values rewritten
    columns?: Readonly<Record<string, string>>;
    // "table.constraint"
    constraints?: Readonly<Record<string, string>>;
    // "table.index"
    indexes?: Readonly<Record<string, string>>;
    // "table.trigger"
    triggers?: Readonly<Record<string, string>>;
    // "name(argument types)"
    functions?: Readonly<Record<string, string>>;
  };
}

export interface Verdict {
  failures: Array<string>;
  // declared changes that happened
  accepted: Array<string>;
  notes: Array<string>;
}

type Kind = keyof NonNullable<Declarations['declares']>;

const keysOf = <T>(record: Readonly<Record<string, T>>): Array<string> =>
  Object.keys(record).toSorted();

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

// What every rule below reads and writes.
interface Judging {
  before: Structure;
  after: Structure;
  declared: NonNullable<Declarations['declares']>;
  verdict: Verdict;
  // "kind:key" of every declaration a change matched
  used: Set<string>;
  goneTables: Set<string>;
}

// A change that fails unless the step's declarations of `kind` name `key`.
const unlessDeclared = (j: Judging, kind: Kind, key: string, what: string): void => {
  const reason = j.declared[kind]?.[key];
  if (reason === undefined) {
    j.verdict.failures.push(`${what} (not declared)`);
  } else {
    j.used.add(`${kind}:${key}`);
    j.verdict.accepted.push(`${what} (declared: ${reason})`);
  }
};

const judgeTables = (j: Judging): void => {
  for (const table of j.goneTables) unlessDeclared(j, 'tables', table, `${table}: table gone`);
  for (const table of keysOf(j.after.tables)) {
    if (!(table in j.before.tables)) j.verdict.notes.push(`${table}: table added`);
  }
};

const judgeColumn = (j: Judging, key: string, old: Column, current: Column | undefined): void => {
  if (current === undefined) {
    unlessDeclared(j, 'columns', key, `${key}: column dropped`);
    return;
  }
  const changes: Array<string> = [];
  if (old.type !== current.type) changes.push(`type ${old.type} -> ${current.type}`);
  if (old.notNull !== current.notNull) {
    changes.push(current.notNull ? 'made NOT NULL' : 'made nullable');
  }
  if (changes.length > 0) unlessDeclared(j, 'columns', key, `${key}: ${changes.join(', ')}`);
  if (old.default !== current.default) {
    j.verdict.notes.push(
      `${key}: default ${old.default ?? 'none'} -> ${current.default ?? 'none'}`,
    );
  }
};

const judgeColumns = (j: Judging): void => {
  for (const table of keysOf(j.before.tables)) {
    const was = j.before.tables[table];
    const now = j.after.tables[table];
    if (was === undefined || now === undefined) continue;
    for (const column of keysOf(was.columns)) {
      const old = was.columns[column];
      if (old !== undefined) judgeColumn(j, `${table}.${column}`, old, now.columns[column]);
    }
    for (const column of keysOf(now.columns)) {
      if (!(column in was.columns)) j.verdict.notes.push(`${table}.${column}: column added`);
    }
  }
};

const judgeLoss = (
  j: Judging,
  table: string,
  change: TableRows,
  loss: { rows: number; reason: string } | undefined,
): void => {
  if (change.lost === 0) {
    if (loss !== undefined) {
      j.verdict.failures.push(
        `${table}: no row lost, but the step declares ${loss.rows}: ${loss.reason}`,
      );
    }
    return;
  }
  const what = `${table}: ${plural(change.lost, 'row')} lost (${change.before} -> ${change.after})`;
  if (loss === undefined) j.verdict.failures.push(`${what} (not declared)`);
  else if (loss.rows === change.lost) j.verdict.accepted.push(`${what} (declared: ${loss.reason})`);
  else j.verdict.failures.push(`${what}, but the step declares ${loss.rows}: ${loss.reason}`);
};

const judgeRows = (
  j: Judging,
  rows: RowsDiff,
  rowLoss: NonNullable<Declarations['rowLoss']>,
): void => {
  for (const table of keysOf(rows)) {
    const change = rows[table];
    if (change === undefined) continue;
    judgeLoss(j, table, change, rowLoss[table]);
    if (change.gained > 0) {
      j.verdict.notes.push(
        `${table}: ${plural(change.gained, 'row')} gained (${change.before} -> ${change.after})`,
      );
    }
    if (!change.compared && !j.goneTables.has(table) && change.before > 0) {
      j.verdict.notes.push(
        `${table}: values not compared (no key to match its rows on both sides)`,
      );
    }
    for (const column of keysOf(change.changed)) {
      const n = change.changed[column] ?? 0;
      const key = `${table}.${column}`;
      if (n > 0) {
        unlessDeclared(
          j,
          'columns',
          key,
          `${key}: ${plural(n, 'row')} of ${change.before} changed value`,
        );
      }
    }
  }
  for (const table of keysOf(rowLoss)) {
    if (!(table in rows)) {
      j.verdict.failures.push(
        `${table}: the step declares ${rowLoss[table]?.rows} rows lost from a table that did not exist`,
      );
    }
  }
};

const judgeDefinitions = (
  j: Judging,
  kind: 'constraints' | 'indexes' | 'triggers',
  label: string,
): void => {
  const was = j.before[kind];
  const now = j.after[kind];
  for (const key of keysOf(was)) {
    const old = was[key];
    const current = now[key];
    if (old === undefined) continue;
    // a declared table drop takes its constraints, indexes and triggers with it
    const goneWithTable =
      j.goneTables.has(old.table) && j.declared.tables?.[old.table] !== undefined;
    if (current === undefined) {
      if (!goneWithTable) unlessDeclared(j, kind, key, `${key}: ${label} gone`);
    } else if (old.definition !== current.definition) {
      unlessDeclared(
        j,
        kind,
        key,
        `${key}: ${label} changed from "${old.definition}" to "${current.definition}"`,
      );
    }
  }
  for (const key of keysOf(now)) {
    if (!(key in was)) j.verdict.notes.push(`${key}: ${label} added`);
  }
};

const judgeIndexValidity = (j: Judging): void => {
  for (const key of keysOf(j.after.indexes)) {
    if (j.after.indexes[key]?.valid === false && j.before.indexes[key]?.valid !== false) {
      j.verdict.failures.push(`${key}: index not valid`);
    }
  }
};

const judgeFunctions = (j: Judging): void => {
  for (const signature of keysOf(j.before.functions)) {
    const current = j.after.functions[signature];
    if (current === undefined) {
      unlessDeclared(j, 'functions', signature, `${signature}: function gone`);
    } else if (current !== j.before.functions[signature]) {
      unlessDeclared(j, 'functions', signature, `${signature}: function changed`);
    }
  }
  for (const signature of keysOf(j.after.functions)) {
    if (!(signature in j.before.functions)) j.verdict.notes.push(`${signature}: function added`);
  }
};

const noteUnused = (j: Judging): void => {
  for (const kind of [
    'tables',
    'columns',
    'constraints',
    'indexes',
    'triggers',
    'functions',
  ] as const) {
    const reasons = j.declared[kind] ?? {};
    for (const key of keysOf(reasons)) {
      if (!j.used.has(`${kind}:${key}`)) {
        j.verdict.notes.push(`${key}: declared (${reasons[key]}) but nothing of it changed`);
      }
    }
  }
};

export const judge = (
  before: Structure,
  after: Structure,
  rows: RowsDiff,
  step: Declarations,
): Verdict => {
  const j: Judging = {
    before,
    after,
    declared: step.declares ?? {},
    verdict: { failures: [], accepted: [], notes: [] },
    used: new Set(),
    goneTables: new Set(keysOf(before.tables).filter((table) => !(table in after.tables))),
  };
  judgeTables(j);
  judgeColumns(j);
  judgeRows(j, rows, step.rowLoss ?? {});
  judgeDefinitions(j, 'constraints', 'constraint');
  judgeDefinitions(j, 'indexes', 'index');
  judgeDefinitions(j, 'triggers', 'trigger');
  judgeIndexValidity(j);
  judgeFunctions(j);
  noteUnused(j);
  return j.verdict;
};
