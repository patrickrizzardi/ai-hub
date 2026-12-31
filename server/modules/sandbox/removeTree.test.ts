import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropScratch, newScratch } from './bwrap';
import { until } from '../../test/polling';

/*
 * Removing what an agent leaves behind (removeTree.ts, bwrap.ts dropScratch). High tier (the
 * sandbox's boundary): the removal runs as the hub, on a tree an agent wrote, so it must delete all
 * of it, and nothing outside it.
 */

const outside = mkdtempSync(join(tmpdir(), 'remove-tree-outside-'));

afterAll(() => {
  chmodSync(join(outside, 'kept'), 0o755);
  rmSync(outside, { recursive: true, force: true });
});

describe("a launch's scratch folder", () => {
  test("High: is removed whole, read-only folders included, and a symlink out of it is not followed (bug: a scratch folder holding a folder its agent made read-only (Go's module cache, or `chmod 555` on purpose) left in the hub's /tmp, since a plain recursive rm cannot empty it; one made unreadable (`chmod 000`) left the same way; and the fix following a symlink the agent planted, so the hub makes a folder outside the scratch writable or deletes what is in it)", async () => {
    mkdirSync(join(outside, 'kept'));
    writeFileSync(join(outside, 'kept', 'file'), 'kept');
    chmodSync(join(outside, 'kept'), 0o555);
    const scratch = newScratch('agent-test-');
    const home = join(scratch, 'home');
    mkdirSync(join(home, 'go/pkg/mod/example.com/m@v1.0.0'), { recursive: true });
    writeFileSync(join(home, 'go/pkg/mod/example.com/m@v1.0.0/go.mod'), 'module m\n');
    mkdirSync(join(home, 'sealed/inner'), { recursive: true });
    writeFileSync(join(home, 'sealed/inner/file'), 'x');
    symlinkSync(join(outside, 'kept'), join(home, 'go/pkg/mod/out'));
    for (const dir of ['go/pkg/mod/example.com/m@v1.0.0', 'go/pkg/mod/example.com', 'go/pkg/mod']) {
      chmodSync(join(home, dir), 0o555);
    }
    chmodSync(join(home, 'sealed/inner'), 0o000);
    chmodSync(join(home, 'sealed'), 0o000);
    dropScratch(scratch);
    // the removal runs in the background, as it does where a launch's process has exited
    await until(() => !existsSync(scratch), { tries: 100, intervalMs: 5, onTimeout: 'false' });
    expect(existsSync(scratch)).toBe(false);
    expect([
      statSync(join(outside, 'kept')).mode & 0o777,
      existsSync(join(outside, 'kept', 'file')),
    ]).toEqual([0o555, true]);
  });
});
