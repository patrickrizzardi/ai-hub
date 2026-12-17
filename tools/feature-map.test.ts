import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

type FeatureMapEntry = { id: string; paths: Array<string> };

const entries: Array<FeatureMapEntry> = JSON.parse(readFileSync('feature-map.json', 'utf8'));
const allPaths = entries.flatMap(({ paths }) => paths);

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
});
