import { expect, test } from 'bun:test';
import { readinessOf } from './readiness';
import { VERIFICATION_CATEGORIES } from './verificationCategories';

/*
 * Medium tier: the per-kind status the Git tab's readiness line (#2232) draws its rows from. Bug it
 * catches: a kind shown covered that readiness counts as missing, or an n/a without its reason.
 */

test('readiness gives every kind its status, with the check and files, the reason, or what is wrong', () => {
  const idAt = (index: number): string => VERIFICATION_CATEGORIES[index]?.id ?? '';
  const covered = idAt(0);
  const noDefines = idAt(1);
  const deadPattern = idAt(2);
  const notNamed = idAt(3);
  const notApplicable = idAt(4);
  const ids = VERIFICATION_CATEGORIES.map((category) => category.id);
  const { kinds, missing } = readinessOf({
    manifest: {
      kind: 'ok',
      mappings: {
        [covered ?? '']: { kind: 'check', check: 'validate', defines: ['knip.json'] },
        [noDefines ?? '']: { kind: 'check', check: 'validate', defines: [] },
        [deadPattern ?? '']: { kind: 'check', check: 'validate', defines: ['gone.cfg'] },
        [notApplicable ?? '']: { kind: 'na', reason: 'no Dockerfile' },
      },
    },
    map: { kind: 'missing' },
    baseFiles: { kind: 'ok', paths: ['knip.json'], symlinks: [] },
  });
  expect(kinds.map((kind) => kind.id)).toEqual(ids);
  expect(kinds.find((kind) => kind.id === covered)).toEqual({
    id: covered,
    state: 'covered',
    check: 'validate',
    defines: ['knip.json'],
  });
  expect(kinds.find((kind) => kind.id === notApplicable)).toEqual({
    id: notApplicable,
    state: 'na',
    reason: 'no Dockerfile',
  });
  const missingStates = [noDefines, deadPattern, notNamed].map(
    (category) => kinds.find((kind) => kind.id === category)?.state,
  );
  expect(missingStates).toEqual(['missing', 'missing', 'missing']);
  expect(missing.length).toBeGreaterThan(0);
});

test('readiness counts a waived kind as satisfied and keeps it apart from n/a', () => {
  const waived = VERIFICATION_CATEGORIES[0]?.id ?? '';
  const { kinds, missing } = readinessOf({
    manifest: {
      kind: 'ok',
      mappings: Object.fromEntries(
        VERIFICATION_CATEGORIES.map((category) => [
          category.id,
          category.id === waived
            ? { kind: 'waived', reason: 'no Windows runner' }
            : { kind: 'na', reason: 'none' },
        ]),
      ),
    },
    map: { kind: 'missing' },
    baseFiles: { kind: 'ok', paths: [], symlinks: [] },
  });
  expect(kinds.find((kind) => kind.id === waived)).toEqual({
    id: waived,
    state: 'waived',
    reason: 'no Windows runner',
  });
  expect(missing).toEqual([]);
});

test('readiness gives no kinds when the manifest could not be read, and every kind missing when there is none', () => {
  const facts = {
    map: { kind: 'missing' as const },
    baseFiles: { kind: 'ok' as const, paths: [], symlinks: [] },
  };
  expect(readinessOf({ ...facts, manifest: { kind: 'unreadable', problem: 'x' } }).kinds).toEqual(
    [],
  );
  const none = readinessOf({ ...facts, manifest: { kind: 'missing' } }).kinds;
  expect(none).toHaveLength(VERIFICATION_CATEGORIES.length);
  expect(none.every((kind) => kind.state === 'missing')).toBe(true);
});
