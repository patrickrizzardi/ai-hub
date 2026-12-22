import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const checkMigrationNames = (names: Array<string>): { exitCode: number; stderr: string } => {
  const root = mkdtempSync(join(tmpdir(), 'check-migrations-'));
  const folder = join(root, 'server/database/migrations');
  mkdirSync(folder, { recursive: true });
  for (const name of names) writeFileSync(join(folder, name), '');
  const result = Bun.spawnSync(['bun', join(import.meta.dir, 'check-migrations.mjs'), root]);
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
};

describe('migration-names check', () => {
  test.each([
    ['numbered migrations up to the last numbered one', ['0-sequelize-meta.ts', '184-last.ts']],
    ['stamped migrations', ['2026_12_22_073015_add_browser_drive_kind.ts']],
    ['both forms together', ['183-old.ts', '2026_12_22_073015_add_x.ts', '2026_12_22_073016_b.ts']],
  ])('High: passes %s', (_case, names) => {
    expect(checkMigrationNames(names).exitCode).toBe(0);
  });

  test.each([
    [
      'a new numbered migration above the last numbered one',
      ['185-next-number.ts'],
      '185-next-number.ts',
    ],
    ['a month that does not exist', ['2026_13_22_073015_add_x.ts'], 'not a real UTC date and time'],
    [
      'two migrations with one stamp',
      ['2026_12_22_073015_a.ts', '2026_12_22_073015_b.ts'],
      'shared by',
    ],
    ['a stamp with a capital or a dash in the name', ['2026_12_22_073015_Add-X.ts'], 'not named'],
    ['a stamp without seconds', ['2026_12_22_0730_add_x.ts'], 'not named'],
    ['a file that is not a ts file', ['2026_12_22_073015_add_x.sql'], 'not named'],
  ])('High: fails %s', (_case, names, problem) => {
    const { exitCode, stderr } = checkMigrationNames(names);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(problem);
    expect(stderr).toContain('date -u +%Y_%m_%d_%H%M%S');
  });
});
