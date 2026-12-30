import { errorText } from '../../shared/utils/errorText';
/*
 * The rules the migration rehearsal (rehearse.ts) checks before it writes anything, and the names
 * and age rule its sweep and the migration chain test's (migration-tests/scratch.ts) go by. Pure
 * functions, no database, so each is tested on its own (server/test/rehearsal-guards.test.ts). The
 * verdict on what the migrations did to the copy is rehearsal-verdict.ts.
 */

// Every database the rehearsal creates, restores into, migrates or drops carries this prefix.
export const SCRATCH_PREFIX = 'hub_rehearsal_';
// Every database the migration chain test (bun run test:migrations) creates carries this one.
export const CHAIN_PREFIX = 'hub_chain_';

// Only names this pattern admits are ever written into SQL as identifiers by the rehearsal.
const SCRATCH_NAME = /^hub_rehearsal_[a-z0-9_]+$/;

// A fresh scratch name: the prefix, the UTC time to the second, and a random suffix.
export const scratchName = (now: Date = new Date(), prefix: string = SCRATCH_PREFIX): string => {
  const stamp = now.toISOString().replaceAll(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
  return `${prefix}${stamp}_${suffix}`;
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

// How long a scratch database is left to the run that made it before a sweep counts it as left over.
const SWEEP_AFTER_MS = 60 * 60 * 1000;

/*
 * What a sweep may do with the database `name`:
 *  - 'leftover': a name with `prefix`, not the real database's, whose time (prefix, then
 *    YYYYMMDD_HHMMSS, then _) is more than an hour old. Only these are dropped.
 *  - 'recent': the same, made an hour ago or less (a run that has just created its scratch holds no
 *    connection to it until its restore starts, so "nobody connected" alone would not protect it).
 *  - 'unreadable': the prefix, but no time in the name that is a real UTC time. Left alone and
 *    reported, since nothing says how old it is or who made it.
 *  - 'other': not a name of this prefix, or the real database's name. Never touched.
 */
export type SweepStatus = 'leftover' | 'recent' | 'unreadable' | 'other';

export const sweepStatus = (
  name: string,
  real: string,
  now: Date = new Date(),
  prefix: string = SCRATCH_PREFIX,
): SweepStatus => {
  if (name === real || !name.startsWith(prefix) || !/^[a-z0-9_]+$/.test(name)) return 'other';
  const stamp = new RegExp(`^${prefix}(\\d{4})(\\d{2})(\\d{2})_(\\d{2})(\\d{2})(\\d{2})_`).exec(
    name,
  );
  if (stamp === null) return 'unreadable';
  const [, year, month, day, hour, minute, second] = stamp;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const made = new Date(iso);
  // a time that does not read back (month 13, 25 o'clock) is not a time
  if (Number.isNaN(made.getTime()) || made.toISOString() !== iso) return 'unreadable';
  return now.getTime() - made.getTime() > SWEEP_AFTER_MS ? 'leftover' : 'recent';
};

// Whether a sweep may drop `name` (sweepStatus says 'leftover').
export const isLeftover = (
  name: string,
  real: string,
  now: Date = new Date(),
  prefix: string = SCRATCH_PREFIX,
): boolean => sweepStatus(name, real, now, prefix) === 'leftover';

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

/*
 * The migrations the rehearsal applies: those on disk the real database has not recorded, in the
 * files' order. `ahead` lists what the record holds with no file on disk (the database is ahead of
 * this checkout, or a migration was renamed); the rehearsal refuses to judge a checkout against a
 * database it does not describe.
 */
export const pendingMigrations = (
  onDisk: ReadonlyArray<string>,
  recorded: ReadonlySet<string>,
): { pending: Array<string>; ahead: Array<string> } => ({
  pending: onDisk.filter((name) => !recorded.has(name)),
  ahead: [...recorded].filter((name) => !onDisk.includes(name)).toSorted(),
});

/*
 * The code of the first error in `error`'s chain that carries one (Sequelize keeps the driver's
 * error as `parent` and `original`, wrappers keep theirs as `cause`): a SQLSTATE when the database
 * raised it, a system code (EPIPE, ECONNRESET) when the connection to it failed. A system error is
 * told apart by the errno or syscall Node gives it, not by its code's length: EPIPE is five capital
 * letters, the shape of a SQLSTATE.
 */
const codeOf = (
  error: unknown,
): { kind: 'sqlstate' | 'system'; code: string } | { kind: 'none' } => {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const { code, errno, syscall, parent, original, cause } = current as Record<string, unknown>;
    if (typeof code === 'string') {
      const system = typeof errno === 'number' || typeof syscall === 'string';
      if (!system && /^[0-9A-Z]{5}$/.test(code)) return { kind: 'sqlstate', code };
      return { kind: 'system', code };
    }
    current = parent ?? original ?? cause;
  }
  return { kind: 'none' };
};

// The part of a message that may be printed: no DETAIL, CONTEXT or HINT line, and nothing from the
// first quote on.
const cutAtQuote = (message: string): string => {
  const kept = message
    .split('\n')
    .filter((line) => !/^\s*(?:DETAIL|CONTEXT|HINT)\b/.test(line))
    .join(' ')
    .trim();
  const quote = kept.search(/['"]/);
  return quote === -1 ? kept : `${kept.slice(0, quote).trimEnd()} <removed>`;
};

/*
 * A failed migration's error as the rehearsal may print it, never the raw text, which can carry a
 * cell of the real database:
 *  - SQLSTATE class 22 (data exception: a cast, a range, an encoding): the code and the class title
 *    alone. These messages carry the value they could not take, sometimes outside any quotes (the
 *    bytes of an invalid encoding).
 *  - any other SQLSTATE: the code and the message up to its first single or double quote. Postgres
 *    quotes the names and values it reports; a name after the first quote is lost with the value.
 *  - a system code (the connection failed): the code alone, labelled a connection error.
 *  - no code: the message up to its first quote, like any other SQLSTATE.
 * DETAIL, CONTEXT and HINT lines (the row a constraint refused, the statement) are always dropped.
 * A value a migration's own code writes into its message, unquoted and outside class 22, is not
 * caught.
 */
export const redactError = (error: unknown): string => {
  const found = codeOf(error);
  if (found.kind === 'system') {
    return `connection error${/^[A-Z][A-Z0-9_]*$/.test(found.code) ? ` ${found.code}` : ''}: <removed>`;
  }
  if (found.kind === 'sqlstate' && found.code.startsWith('22')) {
    return `SQLSTATE ${found.code}: data exception`;
  }
  const kept = cutAtQuote(errorText(error));
  return found.kind === 'sqlstate' ? `SQLSTATE ${found.code}: ${kept}` : kept;
};

// Whether `error` came from the database or the connection to it (so its message may carry a value
// of the data).
export const isDatabaseError = (error: unknown): boolean => codeOf(error).kind !== 'none';

/*
 * The rehearsal process's marker. rehearsal-start.ts sets it before anything else in rehearse.ts
 * loads, and the rollback runner (rollback.ts, through rollback-guard.ts) refuses to load or run
 * while it is set, so no path through the rehearsal can roll a migration back, on the copy or
 * anywhere else. Child processes inherit it.
 */
export const REHEARSAL_MARKER = 'HUB_REHEARSAL_PROCESS';

export const refuseDuringRehearsal = (what: string): void => {
  if (Bun.env[REHEARSAL_MARKER] === '1') {
    throw new Error(`Refusing to ${what}: this is a migration rehearsal (${REHEARSAL_MARKER}=1)`);
  }
};
