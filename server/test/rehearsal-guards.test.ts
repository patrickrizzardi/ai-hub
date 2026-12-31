import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CHAIN_PREFIX,
  REHEARSAL_MARKER,
  assertDistinct,
  assertScratchName,
  pendingMigrations,
  redactError,
  scratchName,
  sweepStatus,
} from '../database/rehearsal-guards';
import type { SweepStatus } from '../database/rehearsal-guards';

/*
 * The migration rehearsal's guards (database/rehearsal-guards.ts) and their wiring into the
 * rehearsal's commands. High tier (production data integrity): the rehearsal is what stands
 * between a migration and the real hub database, and each guard below is the one thing that keeps
 * a write off it.
 */

const DATABASE = join(import.meta.dir, '../database');

describe('assertScratchName', () => {
  test.each([
    ['refuses the real database name', 'hub', 'hub', true],
    ['refuses a scratch name that is the real name', 'hub_rehearsal_x', 'hub_rehearsal_x', true],
    ['refuses the prefix alone', 'hub_rehearsal_', 'hub', true],
    ['refuses an empty name', '', 'hub', true],
    ['refuses another prefix', 'hub_test_1', 'hub', true],
    ['refuses the chain prefix', 'hub_chain_20261101_210507_ab12cd34', 'hub', true],
    ['refuses the prefix not at the start', 'x_hub_rehearsal_1', 'hub', true],
    ['refuses an upper-case letter', 'hub_rehearsal_A', 'hub', true],
    ['refuses a quote', 'hub_rehearsal_1"; DROP DATABASE "hub', 'hub', true],
    ['admits a scratch name', 'hub_rehearsal_20261101_210507_ab12cd34', 'hub', false],
  ])(
    'High: %s (bug: a write (create, restore, migrate, drop) aimed at a database that is not a rehearsal scratch, above all the real one, or a name that breaks out of the SQL it is written into)',
    (_case, scratch, real, refused) => {
      const check = (): void => assertScratchName(scratch, real);
      if (refused) expect(check).toThrow('Refusing');
      else expect(check).not.toThrow();
    },
  );

  test('High: admits the name it generates (bug: the generated name failing its own guard, so every rehearsal refuses to start)', () => {
    const name = scratchName(new Date('2026-11-01T21:05:07.199Z'));
    expect(() => assertScratchName(name, 'hub')).not.toThrow();
    expect(name).toStartWith('hub_rehearsal_20261101_210507_');
  });
});

describe('sweepStatus', () => {
  const now = new Date('2026-11-01T21:05:07.000Z');
  test.each([
    ['keeps one made a second ago', 'hub_rehearsal_20261101_210506_ab12cd34', 'recent'],
    [
      'keeps one made 59 minutes 59 seconds ago',
      'hub_rehearsal_20261101_200508_ab12cd34',
      'recent',
    ],
    ['keeps one made exactly 60 minutes ago', 'hub_rehearsal_20261101_200507_ab12cd34', 'recent'],
    [
      'sweeps one made 60 minutes 1 second ago',
      'hub_rehearsal_20261101_200506_ab12cd34',
      'leftover',
    ],
    ['sweeps one made yesterday', 'hub_rehearsal_20261031_210507_ab12cd34', 'leftover'],
    ['leaves alone a prefixed name with no time', 'hub_rehearsal_leftover', 'unreadable'],
    [
      'leaves alone a prefixed name with an impossible time',
      'hub_rehearsal_20261340_250000_x',
      'unreadable',
    ],
    ['never touches another prefix', 'hub_test_20261031_210507_x', 'other'],
    ['never touches the real database', 'hub', 'other'],
  ] as Array<[string, string, SweepStatus]>)(
    'High: %s (bug: the sweep dropping the scratch of a run beside it (created, not yet connected to), a prefixed database nobody can date, or anything that is not a scratch, the real one above all)',
    (_case, name, status) => {
      expect(sweepStatus(name, 'hub', now)).toBe(status);
    },
  );

  test('High: never touches the real database even when it carries the prefix (bug: the sweep dropping the real database when it carries the scratch prefix)', () => {
    const name = 'hub_rehearsal_20261031_210507_x';
    expect(sweepStatus(name, name, now)).toBe('other');
  });

  test("High: applies one prefix at a time (bug: the chain test's sweep dropping a rehearsal scratch, or a rehearsal's a chain one)", () => {
    const chain = `${CHAIN_PREFIX}20261031_210507_ab12cd34`;
    expect(sweepStatus(chain, 'hub', now, CHAIN_PREFIX)).toBe('leftover');
    expect(sweepStatus(chain, 'hub', now)).toBe('other');
    expect(sweepStatus('hub_rehearsal_20261031_210507_x', 'hub', now, CHAIN_PREFIX)).toBe('other');
  });
});

describe('assertDistinct', () => {
  const real = { name: 'hub', oid: 16_384, systemId: '7400000000000000001' };
  test.each([
    ['refuses the same database', { ...real }, true],
    ['refuses the same oid on the same server', { ...real, name: 'hub_rehearsal_1' }, true],
    ['refuses the same name on another server', { ...real, systemId: '1' }, true],
    [
      'admits another database on the same server',
      { ...real, name: 'hub_rehearsal_1', oid: 16_999 },
      false,
    ],
    [
      'admits the same oid on another server',
      { ...real, name: 'hub_rehearsal_1', systemId: '1' },
      false,
    ],
  ])(
    'High: %s (bug: the scratch connection resolving to the real database (a name mix-up, or the same database reached by two names), so the migrations run on the real data)',
    (_case, scratch, refused) => {
      const check = (): void => assertDistinct(real, scratch);
      if (refused) expect(check).toThrow('Refusing');
      else expect(check).not.toThrow();
    },
  );
});

describe('pendingMigrations', () => {
  const onDisk = ['0-a', '1-b', '2-c'];
  const stampedOnDisk = ['0-a', '2026_12_22_090000_early', '2026_12_22_100000_late'];
  test.each([
    ['pends what the record lacks, in file order', ['0-a'], { pending: ['1-b', '2-c'], ahead: [] }],
    ['pends nothing on an up-to-date record', onDisk, { pending: [], ahead: [] }],
    ['reports a record ahead of the files', [...onDisk, '3-d'], { pending: [], ahead: ['3-d'] }],
    [
      'reports a renamed migration',
      ['0-a', '1-old'],
      { pending: ['1-b', '2-c'], ahead: ['1-old'] },
    ],
  ])(
    'High: %s (bug: a database migrated by a newer checkout (or a renamed migration) rehearsed as if nothing were pending, or as if only the files it lacks were)',
    (_case, recorded, expected) => {
      expect(pendingMigrations(onDisk, new Set(recorded))).toEqual(expected);
    },
  );

  test('High: a stamped migration older than one the database recorded is still pending', () => {
    expect(pendingMigrations(stampedOnDisk, new Set(['0-a', '2026_12_22_100000_late']))).toEqual({
      pending: ['2026_12_22_090000_early'],
      ahead: [],
    });
  });
});

describe('redactError', () => {
  const errno = { errno: -32, syscall: 'write' };
  test.each([
    [
      'prints only the code of a cast failure on a value holding a double quote, found down the chain',
      Object.assign(new Error('invalid input syntax for type integer: "ab"secret"'), {
        cause: { parent: { code: '22P02' } },
      }),
      'SQLSTATE 22P02: data exception',
    ],
    [
      'prints only the code of an invalid byte sequence, whose bytes are unquoted',
      Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0xe9 0x2a'), {
        code: '22021',
      }),
      'SQLSTATE 22021: data exception',
    ],
    [
      'prints only the code of a character with no equivalent in the target encoding',
      Object.assign(
        new Error(
          'character with byte sequence 0xe2 0x82 0xac in encoding "UTF8" has no equivalent in encoding "LATIN1"',
        ),
        { code: '22P05' },
      ),
      'SQLSTATE 22P05: data exception',
    ],
    [
      'cuts a message of another class at its first quote, a quote inside a value included',
      Object.assign(new Error('relation "ab"secret" does not exist'), { code: '42P01' }),
      'SQLSTATE 42P01: relation <removed>',
    ],
    [
      'drops the DETAIL, HINT and CONTEXT lines of a multi-line message',
      Object.assign(
        new Error(
          'cannot drop table t because other objects depend on it\nDETAIL:  view secret depends on table t\nHINT:  Use DROP ... CASCADE secret\nCONTEXT:  SQL statement secret',
        ),
        { code: '2BP01' },
      ),
      'SQLSTATE 2BP01: cannot drop table t because other objects depend on it',
    ],
    [
      'cuts an error with no code at its first quote, across lines',
      new Error("No 'value\nsecret' here"),
      'No <removed>',
    ],
    [
      "labels Node's EPIPE, five capitals like a SQLSTATE, a connection error and prints none of it",
      Object.assign(new Error('Connection lost: secret'), {
        parent: Object.assign(new Error('write EPIPE secret'), { code: 'EPIPE', ...errno }),
      }),
      'connection error EPIPE: <removed>',
    ],
    [
      'labels a longer system code a connection error and prints none of it',
      Object.assign(new Error('read ECONNRESET secret'), { code: 'ECONNRESET' }),
      'connection error ECONNRESET: <removed>',
    ],
  ])(
    'High: %s (bug: a failed migration printing a cell of the real database, which Postgres quotes in its message (a cast or range failure), puts in DETAIL (the row a constraint refused), or prints unquoted (the bytes of an invalid encoding); review round 3 found a value holding a double quote leaving a fragment when quotes were paired)',
    (_case, error, printed) => {
      expect(redactError(error)).toBe(printed);
      expect(redactError(error)).not.toContain('secret');
      expect(redactError(error)).not.toMatch(/0x[0-9a-f]{2}/);
    },
  );
});

// A process with nowhere to connect to: a guard that fails to fire meets a refused connection, not
// a database, so a broken guard fails these tests without touching anything.
const NO_DATABASE = {
  PATH: Bun.env['PATH'] ?? '',
  POSTGRES_HOST: '127.0.0.1',
  POSTGRES_PORT: '1',
  POSTGRES_USER: 'nobody',
  POSTGRES_PASSWORD: 'unused',
  POSTGRES_DB: 'hub',
};

const spawn = async (
  args: Array<string>,
  env: Record<string, string> = {},
): Promise<{ exitCode: number; output: string }> => {
  const child = Bun.spawn(['bun', ...args], {
    env: { ...NO_DATABASE, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, output: stdout + stderr };
};

describe('the rehearsal commands', () => {
  test.each([
    ['prepare refuses the real database name', 'prepare', 'hub'],
    ['prepare refuses a name without the prefix', 'prepare', 'other'],
    ['run refuses the real database name', 'run', 'hub'],
    ['run refuses a name without the prefix', 'run', 'other'],
    ['drop refuses the real database name', 'drop', 'hub'],
    ['drop refuses a name without the prefix', 'drop', 'other'],
  ])(
    'High: %s (bug: a write path of the rehearsal (create, migrate, drop) that does not check the name it was given before it connects, so `rehearse.ts drop hub` would drop the real database)',
    async (_case, command, name) => {
      const { exitCode, output } = await spawn([join(DATABASE, 'rehearse.ts'), command, name]);
      expect(output).toContain('Refusing');
      expect(exitCode).toBe(2);
    },
  );

  test("High: drop refuses a prefixed name that is the real database name (bug: a prefixed name that is also the real database's name getting through)", async () => {
    const name = 'hub_rehearsal_20261101_210507_ab12cd34';
    const { exitCode, output } = await spawn([join(DATABASE, 'rehearse.ts'), 'drop', name], {
      POSTGRES_DB: name,
    });
    expect(output).toContain(
      'Refusing to touch "hub_rehearsal_20261101_210507_ab12cd34": it is the real database\'s name',
    );
    expect(exitCode).toBe(2);
  });
});

describe('the rehearsal never rolls a migration back', () => {
  test('High: the rollback entry refuses to run under the rehearsal marker (bug: the rollback runner loading inside a rehearsal (imported by a module the rehearsal grows, or started as a child process), where it would undo a migration on whatever database it reaches)', async () => {
    const { exitCode, output } = await spawn([join(DATABASE, 'rollback.ts')], {
      [REHEARSAL_MARKER]: '1',
    });
    expect(output).toContain('Refusing to load the rollback runner');
    expect(exitCode).not.toBe(0);
  });

  test('High: no module the rehearsal loads imports the rollback runner (bug: rehearse.ts, or any module it loads (statically, by a dynamic import(), or as a migration or step it runs), importing the rollback runner at all)', async () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const roots = [
      join(DATABASE, 'rehearse.ts'),
      // loaded by path, which no import scan can follow: loadMigration and loadStep
      ...(await readdir(join(DATABASE, 'migrations'))).map((file) =>
        join(DATABASE, 'migrations', file),
      ),
      ...(await readdir(join(DATABASE, '../migration-tests/steps'))).map((file) =>
        join(DATABASE, '../migration-tests/steps', file),
      ),
    ];
    const seen = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
      const file = queue.pop();
      if (file === undefined || seen.has(file)) continue;
      seen.add(file);
      const imports = transpiler.scanImports(await Bun.file(file).text());
      for (const { path } of imports) {
        if (!path.startsWith('.') && !path.startsWith('/')) continue;
        const resolved = Bun.resolveSync(path, dirname(file));
        if (!resolved.includes('/node_modules/')) queue.push(resolved);
      }
    }
    // the walk reaches what rehearse.ts loads only by a dynamic import(), so it follows those
    expect(seen).toContain(join(DATABASE, 'migrate.ts'));
    expect(seen).not.toContain(join(DATABASE, 'rollback.ts'));
  });
});
