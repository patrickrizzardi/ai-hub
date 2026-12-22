import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

type FeatureMapEntry = { id: string; paths: Array<string> };

const entries: Array<FeatureMapEntry> = JSON.parse(readFileSync('feature-map.json', 'utf8'));
const allPaths = entries.flatMap(({ paths }) => paths);
const clientFiles = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', 'client'],
  {
    encoding: 'utf8',
  },
)
  .split('\n')
  .filter((file) => file !== '');
const isMapped = (file: string) => allPaths.some((path) => new Bun.Glob(path).match(file));

describe('feature-map.json', () => {
  test('Medium: a server-only PR that shrinks a baseline is held for a drive', () => {
    const rootFiles = allPaths.filter((path) => !path.includes('/'));
    expect(rootFiles).toEqual([]);
  });

  test('Medium: a PR that touches a client file still falls in an entry', () => {
    const shell = entries.find(({ id }) => id === 'app-shell');
    expect(shell?.paths).toContain('client/src/main.tsx');
    expect(entries.length).toBeGreaterThan(1);
  });

  test('Medium: a PR that only touches client tests or test fakes is not held for a drive', () => {
    const testSupportFiles = [
      'client/src/features/sessions/AgentPaneObservers.test.tsx',
      'client/src/features/sessions/testServer.tsx',
    ];
    expect(testSupportFiles.every((file) => clientFiles.includes(file))).toBe(true);
    expect(testSupportFiles.filter(isMapped)).toEqual([]);
    expect(
      clientFiles.filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)).filter(isMapped),
    ).toEqual([]);
    expect(isMapped('client/src/features/sessions/SessionsPage.tsx')).toBe(true);
  });

  test('Medium: a shared validation file lands in the pages that import it, not in every page', () => {
    const touching = (file: string) =>
      entries
        .filter(({ paths }) => paths.some((path) => new Bun.Glob(path).match(file)))
        .map(({ id }) => id);
    expect(touching('shared/validation/SessionFile.ts')).toContain('sessions');
    expect(touching('shared/validation/SessionFile.ts')).not.toContain('settings');
    expect(touching('shared/validation/SessionFile.ts')).not.toContain('board');
    expect(touching('client/src/app/AppShell.tsx')).toEqual(['app-shell']);
    expect(touching('client/src/features/sessions/SessionsPage.tsx')).toContain('sessions');
  });
});
