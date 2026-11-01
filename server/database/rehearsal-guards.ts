/*
 * The rules the migration rehearsal (rehearse.ts) checks before it writes anything, and the row
 * count comparison its verdict rests on. Pure functions, no database, so each is tested on its own
 * (server/test/rehearsal-guards.test.ts).
 */

// Every database the rehearsal creates, restores into, migrates or drops carries this prefix.
export const SCRATCH_PREFIX = 'hub_rehearsal_';

// Only names this pattern admits are ever written into SQL as identifiers.
const SCRATCH_NAME = /^hub_rehearsal_[a-z0-9_]+$/;

// A fresh scratch name: the prefix, the UTC time to the second, and a random suffix.
export const scratchName = (now: Date = new Date()): string => {
  const stamp = now.toISOString().replaceAll(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
  return `${SCRATCH_PREFIX}${stamp}_${suffix}`;
};

// Throws unless `scratch` is a rehearsal scratch name and not the real database's name.
export const assertScratchName = (scratch: string, real: string): void => {
  if (!SCRATCH_NAME.test(scratch)) {
    throw new Error(
      `Refusing to touch "${scratch}": a rehearsal writes only to databases named ${SCRATCH_PREFIX}<lowercase letters, digits, underscores>`,
    );
  }
  if (scratch === real) {
    throw new Error(`Refusing to touch "${scratch}": it is the real database's name`);
  }
};

const STAMP = /^hub_rehearsal_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_/;
// How long a scratch database is left to the run that made it before a sweep counts it as left over.
const SWEEP_AFTER_MS = 60 * 60 * 1000;

// Whether a sweep may drop `name`: a scratch name, not the real database's, and not made in the last
// hour (a run that has just created its scratch holds no connection to it until its restore
// starts). A scratch name with no readable time is an old leftover.
export const isLeftover = (name: string, real: string, now: Date = new Date()): boolean => {
  try {
    assertScratchName(name, real);
  } catch {
    return false;
  }
  const parts = STAMP.exec(name)?.slice(1).map(Number);
  if (parts === undefined) return true;
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] = parts;
  const made = Date.UTC(year, month - 1, day, hour, minute, second);
  return now.getTime() - made > SWEEP_AFTER_MS;
};

// Which database a connection reached: the server it is on and the database's oid there.
export interface DatabaseIdentity {
  name: string;
  oid: number;
  systemId: string;
}

// Throws when the two connections reached the same database, whatever names they were given.
export const assertDistinct = (real: DatabaseIdentity, scratch: DatabaseIdentity): void => {
  const sameServer = real.systemId === scratch.systemId;
  if (real.name === scratch.name || (sameServer && real.oid === scratch.oid)) {
    throw new Error(
      `Refusing to go on: the scratch connection reached the real database ("${scratch.name}", oid ${scratch.oid})`,
    );
  }
};

export type RowCounts = Readonly<Record<string, number>>;

export interface CountChange {
  table: string;
  before: number;
  after: number;
}

export interface LossReport {
  // fewer rows after, or a table with rows that is gone; reason set when a migration declared it
  lost: Array<CountChange & { reason?: string }>;
  grew: Array<CountChange>;
  added: Array<string>;
  // tables gone that held no rows
  dropped: Array<string>;
  // the lost tables no migration declared: any entry here fails the rehearsal
  undeclared: Array<string>;
}

// Compares every table's row count before and after; `declared` maps a table to the reason a
// migration gave for shrinking it on purpose.
export const compareCounts = (
  before: RowCounts,
  after: RowCounts,
  declared: Readonly<Record<string, string>> = {},
): LossReport => {
  const report: LossReport = { lost: [], grew: [], added: [], dropped: [], undeclared: [] };
  const tables = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
  for (const table of tables) {
    const was = before[table];
    const now = after[table];
    if (was === undefined) {
      report.added.push(table);
    } else if (now === undefined && was === 0) {
      report.dropped.push(table);
    } else if ((now ?? 0) < was) {
      const reason = declared[table];
      report.lost.push({
        table,
        before: was,
        after: now ?? 0,
        ...(reason === undefined ? {} : { reason }),
      });
      if (reason === undefined) report.undeclared.push(table);
    } else if (now !== undefined && now > was) {
      report.grew.push({ table, before: was, after: now });
    }
  }
  return report;
};
