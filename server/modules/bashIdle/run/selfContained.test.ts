import { describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('the idle watch program as the sandbox has it', () => {
  test('Medium: hub-run and hub-wait fail to load when the program imports a file outside its own folder', async () => {
    const isolatedRoot = mkdtempSync(join(tmpdir(), 'hub-idle-isolated-'));
    try {
      const isolatedProgram = join(isolatedRoot, 'run');
      cpSync(import.meta.dir, isolatedProgram, {
        recursive: true,
        filter: (path) => !path.endsWith('.test.ts'),
      });
      const started = Bun.spawn(
        [process.execPath, '--no-env-file', '--config=/dev/null', join(isolatedProgram, 'main.ts')],
        { cwd: isolatedRoot, stdout: 'pipe', stderr: 'pipe' },
      );
      const [exitCode, stderr] = await Promise.all([
        started.exited,
        new Response(started.stderr).text(),
      ]);
      expect(stderr).toContain('usage: hub-run');
      expect(exitCode).toBe(2);
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  });
});
