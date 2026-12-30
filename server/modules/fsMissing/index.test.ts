import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orWhenMissing, orWhenMissingSync } from '.';

describe('orWhenMissing', () => {
  test('Medium: a missing file gives the fallback, any other read failure still throws', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fs-missing-'));
    expect(await orWhenMissing(readFile(join(folder, 'absent')), null)).toBeNull();
    expect(orWhenMissingSync(() => readFileSync(join(folder, 'absent')), 'gone')).toBe('gone');

    await writeFile(join(folder, 'present'), 'bytes');
    expect(String(await orWhenMissing(readFile(join(folder, 'present')), null))).toBe('bytes');

    const notADirectory = join(folder, 'present', 'child');
    await expect(orWhenMissing(readFile(notADirectory), null)).rejects.toThrow('ENOTDIR');
    expect(() => orWhenMissingSync(() => readFileSync(notADirectory), null)).toThrow('ENOTDIR');
  });
});
