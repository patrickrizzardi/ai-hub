/*
 * The verdict on what one migration did to a database, from a snapshot taken before it and one
 * after (rehearsal-snapshot.ts takes them). Pure, no database, so every rule is tested on its own
 * (server/test/rehearsal-verdict.test.ts). The migration rehearsal (rehearse.ts) judges each pending
 * migration on the copy of the real database, one at a time, and the migration chain test judges
 * every migration on its seeded rows, both against the declarations of that migration's step
 * (migration-tests/step.ts), so a declaration covers only the migration that makes it.
 *
 * A failure, unless the step declares that very change:
 *  - a table gone (and every row it held, which rowLoss must declare as well), made unlogged or
 *    logged, or its row level security switched;
 *  - a column dropped, retyped, made NOT NULL or made nullable, or its default changed (a default is
 *    what every later insert that leaves the column out writes, so a changed one rewrites future
 *    rows the way a backfill rewrites present ones);
 *  - a column that exists before and after holding a different value in any row that exists before
 *    and after. Rows are matched on the key the table had before the migration (its primary key,
 *    else a unique index), so a value moving between rows counts, and so does a key that changed
 *    while its columns survive;
 *  - rows of a table with no key, or whose key's columns did not all survive: their values cannot be
 *    compared, so the table fails closed when it held rows (declared under its table);
 *  - rows lost: rows whose key is gone, so a delete followed by an insert of as many rows is a loss.
 *    A declared loss must name the exact count, and any other count fails;
 *  - a constraint, index (one no constraint owns), user trigger or function gone or redefined; a
 *    trigger disabled or switched to replica only or always; a constraint whose enforcing triggers
 *    (a foreign key's) are switched the same way, as ALTER TABLE ... DISABLE TRIGGER ALL does;
 *  - a sequence gone, moved back, or left below the highest value of any column it belongs to (the
 *    next ids it hands out are taken: an insert with ON CONFLICT DO NOTHING then drops every new row
 *    without an error, as usage's bulkCreate does). A sequence belongs to the column it is owned by
 *    (serial, identity, OWNED BY) and to every column whose default draws from it, owned or not, so
 *    a table rebuilt onto a fresh sequence it does not own is still judged against its ids;
 *  - a sequence no longer owned by its column (OWNED BY NONE) while a column still draws from it.
 * Always a failure: an index that was valid before and is not after.
 * Reported, never a failure: rows gained; tables, columns, constraints, indexes, triggers,
 * functions and sequences added (a sequence added still fails when it starts below its column); a
 * key that changed while its columns survived; any other change of a sequence's owner; rows with a
 * NULL in their key, which are counted but never matched; a declaration with nothing to match.
 * passedSummary (below) is the rehearsal's PASSED report built from these verdicts.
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
  // 'permanent' or 'unlogged' (an unlogged table is emptied by a crash and not replicated)
  persistence: string;
  // row level security: 'off', 'on', or 'on, forced' (applied to the table's owner too)
  rowSecurity: string;
}

// A constraint, index or trigger: the table it is on and its definition as Postgres prints it.
export interface Definition {
  table: string;
  definition: string;
}

export interface Constraint extends Definition {
  // the triggers that enforce it (a foreign key's, on both tables), each table with whether they
  // fire: "agentRules enabled, rules enabled"; empty for a constraint no trigger enforces
  triggers: string;
}

export interface Trigger extends Definition {
  // 'enabled', 'disabled', 'replica only' or 'always'
  enabled: string;
}

// An integer column a sequence belongs to, with its highest value (lowest for a descending
// sequence), null on an empty table.
export interface SequenceColumn {
  table: string;
  column: string;
  extreme: string | null;
}

export interface Sequence {
  // the last value it handed out (one step before its start when it has handed out none), and its
  // step, both as decimal text (a sequence is a bigint)
  position: string;
  increment: string;
  // the column it is owned by (a serial's, an identity's, or OWNED BY); null when none, as after
  // OWNED BY NONE
  ownedBy: { table: string; column: string } | null;
  // every integer column of a public table it belongs to: the one it is owned by and every one whose
  // default draws from it (nextval), owned or not; sorted by table, then column
  columns: ReadonlyArray<SequenceColumn>;
}

export interface Structure {
  tables: Readonly<Record<string, Table>>;
  // keyed "table.name"
  constraints: Readonly<Record<string, Constraint>>;
  indexes: Readonly<Record<string, Definition & { valid: boolean }>>;
  triggers: Readonly<Record<string, Trigger>>;
  // keyed by signature, "name(argument types)"
  functions: Readonly<Record<string, string>>;
  // keyed by name
  sequences: Readonly<Record<string, Sequence>>;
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
  // false when the rows could not be matched (no key before, or a key column gone): lost and gained
  // then come from the counts alone and no value was compared
  compared: boolean;
  // rows before with a NULL in the key they are matched on (a unique index on a nullable column):
  // counted, never matched, so their values were not compared; 0 when compared is false
  unkeyed: number;
}

export type RowsDiff = Readonly<Record<string, TableRows>>;

// What a migration's step says the migration changes on purpose, each with the reason.
export interface Declarations {
  // table -> the exact number of rows the migration removes from it
  rowLoss?: Readonly<Record<string, { rows: number; reason: string }>>;
  declares?: {
    // gone, made unlogged or logged, row level security switched, or rows that cannot be compared
    tables?: Readonly<Record<string, string>>;
    // "table.column": dropped, retyped, nullability or default changed, or values rewritten
    columns?: Readonly<Record<string, string>>;
    // "table.constraint"
    constraints?: Readonly<Record<string, string>>;
    // "table.index"
    indexes?: Readonly<Record<string, string>>;
    // "table.trigger"
    triggers?: Readonly<Record<string, string>>;
    // "name(argument types)"
    functions?: Readonly<Record<string, string>>;
    // sequence name: gone, moved back, below a column it belongs to, or its owner removed while a
    // column still draws from it
    sequences?: Readonly<Record<string, string>>;
  };
}

export interface Verdict {
  failures: Array<string>;
  // declared changes that happened
  accepted: Array<string>;
  notes: Array<string>;
  // the notes that are changes to what existed before, passed without a declaration: a key that
  // changed while its columns survived, a sequence's owner changed (each is also in notes)
  reportedChanges: Array<string>;
  // tables of rows whose values were not compared, each with why: rows that could not be matched
  // (declared, or the table failed), and rows with a NULL in their key
  notCompared: Array<string>;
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

// Whether a declared drop of `table` took the object with it.
const goneWithTable = (j: Judging, table: string): boolean =>
  j.goneTables.has(table) && j.declared.tables?.[table] !== undefined;

const judgeTables = (j: Judging): void => {
  for (const table of keysOf(j.before.tables)) {
    const was = j.before.tables[table];
    const now = j.after.tables[table];
    if (was === undefined) continue;
    if (now === undefined) {
      unlessDeclared(j, 'tables', table, `${table}: table gone`);
      continue;
    }
    const changes: Array<string> = [];
    if (was.persistence !== now.persistence) {
      changes.push(`made ${now.persistence} (was ${was.persistence})`);
    }
    if (was.rowSecurity !== now.rowSecurity) {
      changes.push(`row level security ${now.rowSecurity} (was ${was.rowSecurity})`);
    }
    if (changes.length > 0) unlessDeclared(j, 'tables', table, `${table}: ${changes.join(', ')}`);
  }
  for (const table of keysOf(j.after.tables)) {
    if (!(table in j.before.tables)) j.verdict.notes.push(`${table}: table added`);
  }
};

const defaultText = (value: string | null): string => (value === null ? 'none' : `"${value}"`);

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
  if (old.default !== current.default) {
    changes.push(
      `default changed from ${defaultText(old.default)} to ${defaultText(current.default)}`,
    );
  }
  if (changes.length > 0) unlessDeclared(j, 'columns', key, `${key}: ${changes.join(', ')}`);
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

const columnList = (columns: ReadonlyArray<string>): string => `(${columns.join(', ')})`;

// Why the rows of `table`, which exists before and after, could not be matched.
const unmatchedBecause = (j: Judging, table: string): string => {
  const key = j.before.tables[table]?.key ?? [];
  if (key.length === 0) return 'it has no primary key or unique index to match them on';
  const gone = key.filter((column) => !(column in (j.after.tables[table]?.columns ?? {})));
  return `its key ${columnList(key)} lost ${gone.join(', ')}`;
};

// A key that changed while its columns survived: the rows were matched on the old one.
const noteKeyChange = (j: Judging, table: string): void => {
  const was = j.before.tables[table]?.key ?? [];
  const now = j.after.tables[table]?.key;
  if (now === undefined || was.join() === now.join()) return;
  const change = `${table}: key ${columnList(was)} -> ${now.length === 0 ? 'none' : columnList(now)}; rows matched on ${columnList(was)}`;
  j.verdict.notes.push(change);
  j.verdict.reportedChanges.push(change);
};

// Rows with a NULL in the key they are matched on: counted, never matched, so never compared.
const noteUnkeyed = (j: Judging, table: string, change: TableRows): void => {
  if (change.unkeyed === 0) return;
  const key = columnList(j.before.tables[table]?.key ?? []);
  const what = `${table}: ${plural(change.unkeyed, 'row')} with a NULL in its key ${key}, counted but not value-compared`;
  j.verdict.notes.push(what);
  j.verdict.notCompared.push(what);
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
    if (j.goneTables.has(table)) continue;
    if (change.compared) {
      noteKeyChange(j, table);
      noteUnkeyed(j, table, change);
    } else if (change.before > 0) {
      const what = `${table}: values of ${plural(change.before, 'row')} not compared (${unmatchedBecause(j, table)})`;
      j.verdict.notCompared.push(what);
      unlessDeclared(j, 'tables', table, what);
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

// `stateChange` says what changed besides the definition (whether a trigger fires), if anything.
const judgeDefinitions = <D extends Definition>(
  j: Judging,
  [kind, label]: ['constraints' | 'indexes' | 'triggers', string],
  [was, now]: [Readonly<Record<string, D>>, Readonly<Record<string, D>>],
  stateChange: (old: D, current: D) => string | undefined = () => undefined,
): void => {
  for (const key of keysOf(was)) {
    const old = was[key];
    const current = now[key];
    if (old === undefined) continue;
    if (current === undefined) {
      // a declared table drop takes its constraints, indexes and triggers with it
      if (!goneWithTable(j, old.table)) unlessDeclared(j, kind, key, `${key}: ${label} gone`);
      continue;
    }
    const changes: Array<string> = [];
    if (old.definition !== current.definition) {
      changes.push(`${label} changed from "${old.definition}" to "${current.definition}"`);
    }
    const state = stateChange(old, current);
    if (state !== undefined) changes.push(state);
    if (changes.length > 0) unlessDeclared(j, kind, key, `${key}: ${changes.join(', ')}`);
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

// Whether `sequence` stands behind `column`, so the next value it hands out is one that column
// already holds: below its highest value when it counts up, above its lowest when it counts down.
const behindColumn = ({ position, increment }: Sequence, { extreme }: SequenceColumn): boolean => {
  if (extreme === null) return false;
  const [at, highest] = [BigInt(position), BigInt(extreme)];
  return BigInt(increment) > 0n ? at < highest : at > highest;
};

// Whether `now` stands behind `was`, in the direction the sequence counts.
const movedBack = (was: Sequence, now: Sequence): boolean => {
  const step = BigInt(now.increment) > 0n ? 1n : -1n;
  return (BigInt(now.position) - BigInt(was.position)) * step < 0n;
};

const columnName = ({ table, column }: { table: string; column: string }): string =>
  `${table}.${column}`;

const ownerText = (owner: Sequence['ownedBy']): string =>
  owner === null ? 'no column' : columnName(owner);

// A sequence whose owner changed. Losing the owner while a column still draws from it fails (the
// sequence stops going with its table, and a table rebuilt onto it is no longer tied to it); any
// other change of owner is reported.
const judgeOwner = (j: Judging, name: string, was: Sequence, now: Sequence): void => {
  if (ownerText(was.ownedBy) === ownerText(now.ownedBy)) return;
  if (was.ownedBy !== null && now.ownedBy === null && now.columns.length > 0) {
    unlessDeclared(
      j,
      'sequences',
      name,
      `${name}: no longer owned by ${columnName(was.ownedBy)}, while ${now.columns.map(columnName).join(', ')} still draws from it`,
    );
    return;
  }
  const change = `${name}: sequence owned by ${ownerText(now.ownedBy)} (was ${ownerText(was.ownedBy)})`;
  j.verdict.notes.push(change);
  j.verdict.reportedChanges.push(change);
};

// Each column `now` stands behind fails unless declared, or is reported when the sequence already
// stood behind that same column before the migration (the database's state, not this migration's).
const judgeBehind = (j: Judging, name: string, now: Sequence, was: Sequence | undefined): void => {
  for (const column of now.columns) {
    if (!behindColumn(now, column)) continue;
    const what = `${name}: sequence at ${now.position}, behind ${columnName(column)} (${column.extreme}), so the next values it hands out are taken`;
    const before = was?.columns.find((c) => columnName(c) === columnName(column));
    if (was !== undefined && before !== undefined && behindColumn(was, before)) {
      j.verdict.notes.push(`${what}; it was already behind before this migration`);
    } else {
      unlessDeclared(j, 'sequences', name, what);
    }
  }
};

const judgeSequences = (j: Judging): void => {
  for (const name of keysOf(j.before.sequences)) {
    const was = j.before.sequences[name];
    const now = j.after.sequences[name];
    if (was === undefined) continue;
    if (now === undefined) {
      // a declared table drop takes the sequences it owns with it
      if (was.ownedBy === null || !goneWithTable(j, was.ownedBy.table)) {
        unlessDeclared(
          j,
          'sequences',
          name,
          `${name}: sequence gone (it stood at ${was.position})`,
        );
      }
      continue;
    }
    if (movedBack(was, now)) {
      unlessDeclared(
        j,
        'sequences',
        name,
        `${name}: sequence moved back from ${was.position} to ${now.position}`,
      );
    }
    judgeOwner(j, name, was, now);
  }
  for (const name of keysOf(j.after.sequences)) {
    const now = j.after.sequences[name];
    if (now === undefined) continue;
    const was = j.before.sequences[name];
    if (was === undefined) j.verdict.notes.push(`${name}: sequence added`);
    judgeBehind(j, name, now, was);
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
    'sequences',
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
    verdict: { failures: [], accepted: [], notes: [], reportedChanges: [], notCompared: [] },
    used: new Set(),
    goneTables: new Set(keysOf(before.tables).filter((table) => !(table in after.tables))),
  };
  judgeTables(j);
  judgeColumns(j);
  judgeRows(j, rows, step.rowLoss ?? {});
  judgeDefinitions(
    j,
    ['constraints', 'constraint'],
    [before.constraints, after.constraints],
    (old, current) =>
      old.triggers === current.triggers
        ? undefined
        : `enforcing triggers changed from "${old.triggers}" to "${current.triggers}"`,
  );
  judgeDefinitions(j, ['indexes', 'index'], [before.indexes, after.indexes]);
  judgeDefinitions(j, ['triggers', 'trigger'], [before.triggers, after.triggers], (old, current) =>
    old.enabled === current.enabled ? undefined : `trigger ${current.enabled} (was ${old.enabled})`,
  );
  judgeIndexValidity(j);
  judgeFunctions(j);
  judgeSequences(j);
  noteUnused(j);
  return j.verdict;
};

const list = (items: ReadonlyArray<string>): string =>
  items.length === 0 ? ' none' : items.map((item) => `\n    ${item}`).join('');

/*
 * The rehearsal's PASSED report, for pending migrations none of which failed. It says that nothing
 * existing changed only when no migration made a declared change or a reported one (a key, a
 * sequence's owner) and every value was compared; otherwise it lists, migration by migration, each
 * of those changes in one group and, in another, each table whose values were not compared, with
 * why, so it never claims a value unchanged that was never looked at.
 */
export const passedSummary = (
  judged: ReadonlyArray<{ migration: string; verdict: Verdict }>,
): string => {
  const changes = judged.flatMap(({ migration, verdict }) => [
    ...verdict.accepted.map((change) => `${migration}: ${change}`),
    ...verdict.reportedChanges.map(
      (change) => `${migration}: ${change} (reported: passes without a declaration)`,
    ),
  ]);
  const notCompared = judged.flatMap(({ migration, verdict }) =>
    verdict.notCompared.map((table) => `${migration}: ${table}`),
  );
  if (changes.length === 0 && notCompared.length === 0) {
    return 'REHEARSAL PASSED: every pending migration applied to the copy; no row was lost and no existing table, column, default, key, value, sequence, constraint, index, trigger or function changed.';
  }
  const lines = [
    'REHEARSAL PASSED: every pending migration applied to the copy; no row was lost and no existing table, column, default, key, value, sequence, constraint, index, trigger or function changed except as listed here.',
    `Changes to existing rows and schema, each declared by its step or reported as passing:${list(changes)}`,
  ];
  if (notCompared.length > 0) {
    lines.push(`Values NOT compared, only counted:${list(notCompared)}`);
  }
  return lines.join('\n');
};
