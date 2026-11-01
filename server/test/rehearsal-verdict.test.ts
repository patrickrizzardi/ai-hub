import { describe, expect, test } from 'bun:test';
import { judge } from '../database/rehearsal-verdict';
import type { Declarations, Structure, TableRows } from '../database/rehearsal-verdict';

/*
 * The verdict on one migration (database/rehearsal-verdict.ts), which decides whether the
 * rehearsal tells Patrick to migrate the real hub database. High tier (production data integrity).
 *
 * More cases than the usual eight on purpose: each row is one rule of the verdict's contract (the
 * list in the module's header), and each rule is a way real data is lost with the rehearsal
 * saying PASSED. Review round 1's blocker was the rule "a surviving column's values changed",
 * missing; a table without a row for each rule is how one goes missing again.
 */

const base: Structure = {
  tables: {
    t: {
      columns: {
        id: { type: 'bigint', notNull: true, default: null },
        v: { type: 'text', notNull: false, default: null },
      },
      key: ['id'],
    },
  },
  constraints: { 't.t_pkey': { table: 't', definition: 'PRIMARY KEY (id)' } },
  indexes: {
    't.t_v': {
      table: 't',
      definition: 'CREATE INDEX t_v ON public.t USING btree (v)',
      valid: true,
    },
  },
  triggers: {
    't.t_touch': { table: 't', definition: 'CREATE TRIGGER t_touch BEFORE UPDATE ON public.t' },
  },
  functions: { 'touch()': 'CREATE FUNCTION touch() ...' },
};

const same: TableRows = { before: 3, after: 3, lost: 0, gained: 0, changed: {}, compared: true };

// `base` with `change` applied, structure only.
const after = (change: (s: Structure) => Partial<Structure>): Structure => ({
  ...base,
  ...change(base),
});

const withColumn = (s: Structure, column: string, value: unknown): Structure['tables'] => ({
  t: {
    key: ['id'],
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
];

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
      tables: withColumn(s, 'id', { type: 'bigint', notNull: false, default: null }),
    })),
    same,
    {},
    { failures: ['t.id: made nullable (not declared)'] },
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
    { tables: {}, constraints: {}, indexes: {}, triggers: {}, functions: base.functions },
    { ...same, after: 0, lost: 3, compared: false },
    {},
    {
      failures: [
        't: table gone (not declared)',
        't: 3 rows lost (3 -> 0) (not declared)',
        't.t_pkey: constraint gone (not declared)',
        't.t_v: index gone (not declared)',
        't.t_touch: trigger gone (not declared)',
      ],
    },
  ],
  [
    'accepts a declared table drop and loss, and what went with the table',
    { tables: {}, constraints: {}, indexes: {}, triggers: {}, functions: base.functions },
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
      constraints: { 't.t_pkey': { table: 't', definition: 'PRIMARY KEY (id, v)' } },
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
        't.t_touch': { table: 't', definition: 'CREATE TRIGGER t_touch AFTER UPDATE ON public.t' },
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
        u: { columns: {}, key: [] },
      },
      constraints: { ...base.constraints, 'u.u_check': { table: 'u', definition: 'CHECK (true)' } },
      indexes: {
        ...base.indexes,
        't.t_w': { table: 't', definition: 'CREATE INDEX t_w', valid: true },
      },
      triggers: {
        ...base.triggers,
        'u.u_touch': { table: 'u', definition: 'CREATE TRIGGER u_touch' },
      },
      functions: { ...base.functions, 'other()': 'CREATE FUNCTION other()' },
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
      ],
    },
  ],
  [
    'reports, and passes, a changed default and a table it could not compare',
    after((s) => ({
      tables: withColumn(s, 'v', { type: 'text', notNull: false, default: "'x'::text" }),
    })),
    { ...same, compared: false },
    {},
    {
      failures: [],
      notes: [
        "t.v: default none -> 'x'::text",
        't: values not compared (no key to match its rows on both sides)',
      ],
    },
  ],
];

describe('judge', () => {
  test.each(cases)('%s', (_case, afterStructure, rows, step, expected) => {
    const verdict = judge(base, afterStructure, { t: rows }, step);
    if (expected.failures !== undefined) expect(verdict.failures).toEqual(expected.failures);
    if (expected.accepted !== undefined) expect(verdict.accepted).toEqual(expected.accepted);
    if (expected.notes !== undefined) expect(verdict.notes).toEqual(expected.notes);
  });
});
