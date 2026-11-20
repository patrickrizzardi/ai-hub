import { describe, expect, test } from 'bun:test';
import { judge, passedSummary } from '../database/rehearsal-verdict';
import type { Declarations, Sequence, Structure, TableRows } from '../database/rehearsal-verdict';

/*
 * The verdict on one migration (database/rehearsal-verdict.ts), which decides whether the
 * rehearsal tells Patrick to migrate the real hub database. High tier (production data integrity).
 *
 * More cases than the usual eight on purpose: each row is one rule of the verdict's contract (the
 * list in the module's header), and each rule is a way real data is lost with the rehearsal
 * saying PASSED. Review round 1's blocker was the rule "a surviving column's values changed",
 * missing; review round 2 found five more things a migration could change unseen (a sequence reset
 * or a table rebuilt behind its key, a default, a key that changed, a trigger switched off, a table
 * made unlogged). A table without a row for each rule is how one goes missing again, so each of
 * those has its row too, with the boundaries of the fail-closed rule (an empty table, a declared
 * one) and of the sequence rule (already behind before the migration). Review round 3 found a
 * sequence a column's default draws from, unowned, judged against no column, so a usage table
 * rebuilt onto one standing at 0 passed: that rebuild, and an owner removed, have rows as well.
 * passedSummary's rows are one per thing its PASSED line could wrongly say did not change.
 */

const ID_DEFAULT = "nextval('t_id_seq'::regclass)";

// A sequence standing at `position` that t.id draws from, t.id's highest value being `extreme`;
// owned by t.id unless `owned` is false.
const idSequence = (position: string, extreme: string | null, owned = true): Sequence => ({
  position,
  increment: '1',
  ownedBy: owned ? { table: 't', column: 'id' } : null,
  columns: [{ table: 't', column: 'id', extreme }],
});

const base: Structure = {
  tables: {
    t: {
      columns: {
        id: { type: 'bigint', notNull: true, default: ID_DEFAULT },
        v: { type: 'text', notNull: false, default: null },
      },
      key: ['id'],
      persistence: 'permanent',
      rowSecurity: 'off',
    },
  },
  constraints: {
    't.t_pkey': { table: 't', definition: 'PRIMARY KEY (id)', triggers: '' },
    't.t_v_fkey': {
      table: 't',
      definition: 'FOREIGN KEY (v) REFERENCES u(v)',
      triggers: 't enabled, u enabled',
    },
  },
  indexes: {
    't.t_v': {
      table: 't',
      definition: 'CREATE INDEX t_v ON public.t USING btree (v)',
      valid: true,
    },
  },
  triggers: {
    't.t_touch': {
      table: 't',
      definition: 'CREATE TRIGGER t_touch BEFORE UPDATE ON public.t',
      enabled: 'enabled',
    },
  },
  functions: { 'touch()': 'CREATE FUNCTION touch() ...' },
  sequences: {
    t_id_seq: idSequence('3', '3'),
  },
};

const table = base.tables['t'] as NonNullable<Structure['tables']['t']>;
const withTable = (change: Partial<typeof table>): Structure['tables'] => ({
  t: { ...table, ...change },
});

const same: TableRows = {
  before: 3,
  after: 3,
  lost: 0,
  gained: 0,
  changed: {},
  compared: true,
  unkeyed: 0,
};

// `base` with `change` applied, structure only.
const after = (change: (s: Structure) => Partial<Structure>): Structure => ({
  ...base,
  ...change(base),
});

const withColumn = (s: Structure, column: string, value: unknown): Structure['tables'] => ({
  t: {
    ...table,
    columns: Object.fromEntries(
      Object.entries({ ...s.tables['t']?.columns, [column]: value }).filter(
        ([, v]) => v !== undefined,
      ),
    ) as NonNullable<Structure['tables']['t']>['columns'],
  },
});

type Case = [
  name: string,
  after: Structure,
  rows: TableRows,
  step: Declarations,
  expected: { failures?: Array<string>; accepted?: Array<string>; notes?: Array<string> },
  // the structure before the migration, when it is not `base`
  before?: Structure,
];

const NOT_MATCHED = 't: values of 3 rows not compared';

// t.id drawing from a sequence it does not own, standing at 0 (a table rebuilt onto it)
const REBUILT_DEFAULT = "nextval('t_id_seq2'::regclass)";
// t_id_seq owned by no column and drawn from by none
const UNBOUND: Sequence = { position: '3', increment: '1', ownedBy: null, columns: [] };

// a database whose id sequence stood behind its column before the migration ran
const alreadyBehind: Structure = {
  ...base,
  sequences: {
    t_id_seq: idSequence('3', '5'),
  },
};

const cases: Array<Case> = [
  [
    'passes a migration that changes nothing',
    base,
    same,
    {},
    { failures: [], accepted: [], notes: [] },
  ],
  [
    'fails a dropped column',
    after((s) => ({ tables: withColumn(s, 'v', undefined) })),
    same,
    {},
    { failures: ['t.v: column dropped (not declared)'] },
  ],
  [
    'accepts a dropped column its step declares',
    after((s) => ({ tables: withColumn(s, 'v', undefined) })),
    same,
    { declares: { columns: { 't.v': 'unused' } } },
    { failures: [], accepted: ['t.v: column dropped (declared: unused)'] },
  ],
  [
    'fails a retyped column',
    after((s) => ({ tables: withColumn(s, 'v', { type: 'json', notNull: false, default: null }) })),
    same,
    {},
    { failures: ['t.v: type text -> json (not declared)'] },
  ],
  [
    'fails a column made NOT NULL',
    after((s) => ({ tables: withColumn(s, 'v', { type: 'text', notNull: true, default: null }) })),
    same,
    {},
    { failures: ['t.v: made NOT NULL (not declared)'] },
  ],
  [
    'fails a column made nullable',
    after((s) => ({
      tables: withColumn(s, 'id', { type: 'bigint', notNull: false, default: ID_DEFAULT }),
    })),
    same,
    {},
    { failures: ['t.id: made nullable (not declared)'] },
  ],
  // Postgres 18 also stores NOT NULL as a pg_constraint row; the snapshot leaves those out, so the
  // judge sees a NOT NULL column's loss once, through the column. These four rows pin that: the
  // declared drop passes with no constraint failure, and the undeclared losses still fail.
  [
    'accepts a declared drop of a NOT NULL column, with no constraint failure',
    after((s) => ({ tables: withColumn(s, 'v', undefined) })),
    same,
    { declares: { columns: { 't.v': 'unused' } } },
    { failures: [], accepted: ['t.v: column dropped (declared: unused)'] },
    { ...base, tables: withColumn(base, 'v', { type: 'text', notNull: true, default: null }) },
  ],
  [
    'accepts a declared made-nullable column, with no constraint failure',
    base,
    same,
    { declares: { columns: { 't.v': 'relaxed' } } },
    { failures: [], accepted: ['t.v: made nullable (declared: relaxed)'] },
    { ...base, tables: withColumn(base, 'v', { type: 'text', notNull: true, default: null }) },
  ],
  [
    'fails an undeclared drop of a NOT NULL column',
    after((s) => ({ tables: withColumn(s, 'v', undefined) })),
    same,
    {},
    { failures: ['t.v: column dropped (not declared)'] },
    { ...base, tables: withColumn(base, 'v', { type: 'text', notNull: true, default: null }) },
  ],
  [
    'fails an undeclared NOT NULL removal on a NOT NULL column',
    base,
    same,
    {},
    { failures: ['t.v: made nullable (not declared)'] },
    { ...base, tables: withColumn(base, 'v', { type: 'text', notNull: true, default: null }) },
  ],
  [
    'fails a surviving column whose values changed',
    base,
    { ...same, changed: { v: 2 } },
    {},
    { failures: ['t.v: 2 rows of 3 changed value (not declared)'] },
  ],
  [
    'accepts rewritten values its step declares',
    base,
    { ...same, changed: { v: 3 } },
    { declares: { columns: { 't.v': 'recounted' } } },
    { failures: [], accepted: ['t.v: 3 rows of 3 changed value (declared: recounted)'] },
  ],
  [
    'fails lost rows',
    base,
    { ...same, after: 2, lost: 1 },
    {},
    { failures: ['t: 1 row lost (3 -> 2) (not declared)'] },
  ],
  [
    'fails lost rows replaced by as many new ones',
    base,
    { ...same, lost: 2, gained: 2 },
    {},
    { failures: ['t: 2 rows lost (3 -> 3) (not declared)'], notes: ['t: 2 rows gained (3 -> 3)'] },
  ],
  [
    'accepts a loss of exactly the count its step declares',
    base,
    { ...same, after: 1, lost: 2 },
    { rowLoss: { t: { rows: 2, reason: 'expired' } } },
    { failures: [], accepted: ['t: 2 rows lost (3 -> 1) (declared: expired)'] },
  ],
  [
    'fails a loss of another count than its step declares',
    base,
    { ...same, after: 0, lost: 3 },
    { rowLoss: { t: { rows: 2, reason: 'expired' } } },
    { failures: ['t: 3 rows lost (3 -> 0), but the step declares 2: expired'] },
  ],
  [
    'fails a declared loss that did not happen',
    base,
    same,
    { rowLoss: { t: { rows: 2, reason: 'expired' } } },
    { failures: ['t: no row lost, but the step declares 2: expired'] },
  ],
  [
    'fails a table gone with its rows',
    {
      tables: {},
      constraints: {},
      indexes: {},
      triggers: {},
      functions: base.functions,
      sequences: {},
    },
    { ...same, after: 0, lost: 3, compared: false },
    {},
    {
      failures: [
        't: table gone (not declared)',
        't: 3 rows lost (3 -> 0) (not declared)',
        't.t_pkey: constraint gone (not declared)',
        't.t_v_fkey: constraint gone (not declared)',
        't.t_v: index gone (not declared)',
        't.t_touch: trigger gone (not declared)',
        't_id_seq: sequence gone (it stood at 3) (not declared)',
      ],
    },
  ],
  [
    'accepts a declared table drop and loss, and what went with the table',
    {
      tables: {},
      constraints: {},
      indexes: {},
      triggers: {},
      functions: base.functions,
      sequences: {},
    },
    { ...same, after: 0, lost: 3, compared: false },
    { declares: { tables: { t: 'replaced' } }, rowLoss: { t: { rows: 3, reason: 'replaced' } } },
    {
      failures: [],
      accepted: [
        't: table gone (declared: replaced)',
        't: 3 rows lost (3 -> 0) (declared: replaced)',
      ],
    },
  ],
  [
    'fails a redefined constraint, and accepts an index drop its step declares',
    after(() => ({
      constraints: {
        ...base.constraints,
        't.t_pkey': { table: 't', definition: 'PRIMARY KEY (id, v)', triggers: '' },
      },
      indexes: {},
    })),
    same,
    { declares: { indexes: { 't.t_v': 'unused' } } },
    {
      failures: [
        't.t_pkey: constraint changed from "PRIMARY KEY (id)" to "PRIMARY KEY (id, v)" (not declared)',
      ],
      accepted: ['t.t_v: index gone (declared: unused)'],
    },
  ],
  [
    'fails an index left invalid, declared or not',
    after(() => ({
      indexes: {
        't.t_v': { table: 't', definition: base.indexes['t.t_v']?.definition ?? '', valid: false },
      },
    })),
    same,
    { declares: { indexes: { 't.t_v': 'rebuilt' } } },
    { failures: ['t.t_v: index not valid'] },
  ],
  [
    'fails a trigger redefined and a function gone',
    after(() => ({
      triggers: {
        't.t_touch': {
          table: 't',
          definition: 'CREATE TRIGGER t_touch AFTER UPDATE ON public.t',
          enabled: 'enabled',
        },
      },
      functions: {},
    })),
    same,
    {},
    {
      failures: [
        't.t_touch: trigger changed from "CREATE TRIGGER t_touch BEFORE UPDATE ON public.t" to "CREATE TRIGGER t_touch AFTER UPDATE ON public.t" (not declared)',
        'touch(): function gone (not declared)',
      ],
    },
  ],
  [
    'reports, and passes, everything added and rows gained',
    {
      tables: {
        ...withColumn(base, 'w', { type: 'int', notNull: false, default: null }),
        u: { columns: {}, key: [], persistence: 'permanent', rowSecurity: 'off' },
      },
      constraints: {
        ...base.constraints,
        'u.u_check': { table: 'u', definition: 'CHECK (true)', triggers: '' },
      },
      indexes: {
        ...base.indexes,
        't.t_w': { table: 't', definition: 'CREATE INDEX t_w', valid: true },
      },
      triggers: {
        ...base.triggers,
        'u.u_touch': { table: 'u', definition: 'CREATE TRIGGER u_touch', enabled: 'enabled' },
      },
      functions: { ...base.functions, 'other()': 'CREATE FUNCTION other()' },
      sequences: {
        ...base.sequences,
        u_n_seq: { position: '0', increment: '1', ownedBy: null, columns: [] },
      },
    },
    { ...same, after: 5, gained: 2 },
    {},
    {
      failures: [],
      accepted: [],
      notes: [
        'u: table added',
        't.w: column added',
        't: 2 rows gained (3 -> 5)',
        'u.u_check: constraint added',
        't.t_w: index added',
        'u.u_touch: trigger added',
        'other(): function added',
        'u_n_seq: sequence added',
      ],
    },
  ],
  [
    'fails a changed default, naming the old and new text',
    after((s) => ({
      tables: withColumn(s, 'v', { type: 'text', notNull: false, default: "'x'::text" }),
    })),
    same,
    {},
    { failures: [`t.v: default changed from none to "'x'::text" (not declared)`] },
  ],
  [
    'fails a sequence set back below its column (setval to 1)',
    after(() => ({
      sequences: {
        t_id_seq: idSequence('1', '3'),
      },
    })),
    same,
    {},
    {
      failures: [
        't_id_seq: sequence moved back from 3 to 1 (not declared)',
        't_id_seq: sequence at 1, behind t.id (3), so the next values it hands out are taken (not declared)',
      ],
    },
  ],
  [
    'accepts a sequence moved back its step declares',
    after(() => ({
      sequences: {
        t_id_seq: idSequence('2', '2'),
      },
    })),
    { ...same, after: 2, lost: 1 },
    {
      declares: { sequences: { t_id_seq: 'reused' } },
      rowLoss: { t: { rows: 1, reason: 'gone' } },
    },
    {
      failures: [],
      accepted: [
        't: 1 row lost (3 -> 2) (declared: gone)',
        't_id_seq: sequence moved back from 3 to 2 (declared: reused)',
      ],
    },
  ],
  [
    'fails a table rebuilt under its own name and constraint names, with a fresh serial',
    after((s) => ({
      tables: withColumn(s, 'id', {
        type: 'bigint',
        notNull: true,
        default: "nextval('t_new_id_seq'::regclass)",
      }),
      sequences: {
        t_new_id_seq: idSequence('0', '3'),
      },
    })),
    same,
    {},
    {
      failures: [
        `t.id: default changed from "${ID_DEFAULT}" to "nextval('t_new_id_seq'::regclass)" (not declared)`,
        't_id_seq: sequence gone (it stood at 3) (not declared)',
        't_new_id_seq: sequence at 0, behind t.id (3), so the next values it hands out are taken (not declared)',
      ],
      notes: ['t_new_id_seq: sequence added'],
    },
  ],
  [
    'reports, and passes, a sequence that was already behind its column before the migration',
    alreadyBehind,
    same,
    {},
    {
      failures: [],
      notes: [
        't_id_seq: sequence at 3, behind t.id (5), so the next values it hands out are taken; it was already behind before this migration',
      ],
    },
    alreadyBehind,
  ],
  [
    'fails closed on a table with no key that held rows',
    after(() => ({ tables: withTable({ key: [] }) })),
    { ...same, compared: false },
    {},
    {
      failures: [
        `${NOT_MATCHED} (it has no primary key or unique index to match them on) (not declared)`,
      ],
    },
    { ...base, tables: withTable({ key: [] }) },
  ],
  [
    'passes a table with no key that held no rows',
    after(() => ({ tables: withTable({ key: [] }) })),
    { ...same, before: 0, after: 0, compared: false },
    {},
    { failures: [], notes: [] },
    { ...base, tables: withTable({ key: [] }) },
  ],
  [
    'accepts rows it cannot match when its step declares the table',
    after((s) => ({ tables: withColumn(s, 'id', undefined) })),
    { ...same, compared: false },
    { declares: { tables: { t: 'rekeyed' }, columns: { 't.id': 'replaced' } } },
    {
      failures: [],
      accepted: [
        't.id: column dropped (declared: replaced)',
        `${NOT_MATCHED} (its key (id) lost id) (declared: rekeyed)`,
      ],
    },
  ],
  [
    'fails values rewritten under a widened key, matched on the key before',
    after(() => ({ tables: withTable({ key: ['id', 'v'] }) })),
    { ...same, changed: { v: 3 } },
    {},
    {
      failures: ['t.v: 3 rows of 3 changed value (not declared)'],
      notes: ['t: key (id) -> (id, v); rows matched on (id)'],
    },
  ],
  [
    'fails DISABLE TRIGGER ALL: a user trigger and a foreign key switched off',
    after(() => ({
      constraints: {
        ...base.constraints,
        't.t_v_fkey': {
          table: 't',
          definition: 'FOREIGN KEY (v) REFERENCES u(v)',
          triggers: 't disabled, u enabled',
        },
      },
      triggers: {
        't.t_touch': {
          table: 't',
          definition: 'CREATE TRIGGER t_touch BEFORE UPDATE ON public.t',
          enabled: 'disabled',
        },
      },
    })),
    same,
    {},
    {
      failures: [
        't.t_v_fkey: enforcing triggers changed from "t enabled, u enabled" to "t disabled, u enabled" (not declared)',
        't.t_touch: trigger disabled (was enabled) (not declared)',
      ],
    },
  ],
  [
    'fails a table made unlogged, or given row level security',
    after(() => ({ tables: withTable({ persistence: 'unlogged', rowSecurity: 'on' }) })),
    same,
    {},
    {
      failures: [
        't: made unlogged (was permanent), row level security on (was off) (not declared)',
      ],
    },
  ],
  [
    'fails a table rebuilt onto a fresh sequence it does not own, standing behind its ids',
    after((s) => ({
      tables: withColumn(s, 'id', { type: 'bigint', notNull: true, default: REBUILT_DEFAULT }),
      sequences: { t_id_seq2: idSequence('0', '3', false) },
    })),
    same,
    {
      declares: {
        columns: { 't.id': 'rebuilt' },
        sequences: { t_id_seq: 'replaced by t_id_seq2' },
      },
    },
    {
      failures: [
        't_id_seq2: sequence at 0, behind t.id (3), so the next values it hands out are taken (not declared)',
      ],
      notes: ['t_id_seq2: sequence added'],
    },
  ],
  [
    'fails a sequence no longer owned by its column while the column still draws from it',
    after(() => ({ sequences: { t_id_seq: idSequence('3', '3', false) } })),
    same,
    {},
    {
      failures: [
        't_id_seq: no longer owned by t.id, while t.id still draws from it (not declared)',
      ],
    },
  ],
  [
    'accepts an owner removed its step declares',
    after(() => ({ sequences: { t_id_seq: idSequence('3', '3', false) } })),
    same,
    { declares: { sequences: { t_id_seq: 'shared' } } },
    {
      failures: [],
      accepted: [
        't_id_seq: no longer owned by t.id, while t.id still draws from it (declared: shared)',
      ],
    },
  ],
  [
    'reports, and passes, an owner removed from a sequence no column draws from',
    after(() => ({ sequences: { t_id_seq: UNBOUND } })),
    same,
    {},
    { failures: [], notes: ['t_id_seq: sequence owned by no column (was t.id)'] },
  ],
  [
    'reports, and passes, rows with a NULL in a nullable unique key',
    after(() => ({ tables: withTable({ key: ['v'] }) })),
    { ...same, unkeyed: 2 },
    {},
    {
      failures: [],
      notes: ['t: 2 rows with a NULL in its key (v), counted but not value-compared'],
    },
    { ...base, tables: withTable({ key: ['v'] }) },
  ],
];

describe('judge', () => {
  test.each(cases)('%s', (_case, afterStructure, rows, step, expected, before = base) => {
    const verdict = judge(before, afterStructure, { t: rows }, step);
    if (expected.failures !== undefined) expect(verdict.failures).toEqual(expected.failures);
    if (expected.accepted !== undefined) expect(verdict.accepted).toEqual(expected.accepted);
    if (expected.notes !== undefined) expect(verdict.notes).toEqual(expected.notes);
  });
});

const CLEAN =
  'REHEARSAL PASSED: every pending migration applied to the copy; no row was lost and no existing table, column, default, key, value, sequence, constraint, index, trigger or function changed.';
const LISTED =
  'REHEARSAL PASSED: every pending migration applied to the copy; no row was lost and no existing table, column, default, key, value, sequence, constraint, index, trigger or function changed except as listed here.';
const CHANGES =
  'Changes to existing rows and schema, each declared by its step or reported as passing:';
const REPORTED = '(reported: passes without a declaration)';

describe('passedSummary', () => {
  // Bug caught: the PASSED line saying no key, sequence or value changed while a key changed, a
  // sequence's owner changed, or rows were never value-compared (review round 3).
  test.each([
    ['says nothing existing changed only when nothing did', base, same, {}, base, CLEAN],
    [
      'lists a key that changed with the declared changes',
      after(() => ({ tables: withTable({ key: ['id', 'v'] }), indexes: {} })),
      same,
      { declares: { indexes: { 't.t_v': 'unused' } } },
      base,
      `${LISTED}\n${CHANGES}\n    m1: t.t_v: index gone (declared: unused)\n    m1: t: key (id) -> (id, v); rows matched on (id) ${REPORTED}`,
    ],
    [
      "lists a sequence's owner that changed",
      after(() => ({ sequences: { t_id_seq: UNBOUND } })),
      same,
      {},
      base,
      `${LISTED}\n${CHANGES}\n    m1: t_id_seq: sequence owned by no column (was t.id) ${REPORTED}`,
    ],
    [
      'lists rows with a NULL in their key as not compared, with why',
      after(() => ({ tables: withTable({ key: ['v'] }) })),
      { ...same, unkeyed: 2 },
      {},
      { ...base, tables: withTable({ key: ['v'] }) },
      `${LISTED}\n${CHANGES} none\nValues NOT compared, only counted:\n    m1: t: 2 rows with a NULL in its key (v), counted but not value-compared`,
    ],
    [
      'lists a declared table it could not match as not compared, with why',
      after(() => ({ tables: withTable({ key: [] }) })),
      { ...same, compared: false },
      { declares: { tables: { t: 'no key' } } },
      { ...base, tables: withTable({ key: [] }) },
      `${LISTED}\n${CHANGES}\n    m1: ${NOT_MATCHED} (it has no primary key or unique index to match them on) (declared: no key)\nValues NOT compared, only counted:\n    m1: ${NOT_MATCHED} (it has no primary key or unique index to match them on)`,
    ],
  ] as Array<[string, Structure, TableRows, Declarations, Structure, string]>)(
    '%s',
    (_case, afterStructure, rows, step, before, printed) => {
      const verdict = judge(before, afterStructure, { t: rows }, step);
      expect(verdict.failures).toEqual([]);
      expect(passedSummary([{ migration: 'm1', verdict }])).toBe(printed);
    },
  );
});
