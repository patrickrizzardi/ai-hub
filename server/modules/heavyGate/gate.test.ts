import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedCpusFromStatus } from './layout';
import { HEAVY_GATE_DIR, shimScript } from './shims';
import { writeSlotFiles } from './slots';

const GATE = join(HEAVY_GATE_DIR, 'gate.sh');
const cpus = allowedCpusFromStatus(readFileSync('/proc/self/status', 'utf8'));
const coresOfSlot = (slot: number): Array<number> => [cpus[slot % cpus.length] ?? 0];

let work: string;
let lease: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'heavy-gate-'));
  lease = join(work, 'lease');
  writeSlotFiles(lease, { slots: [0, 1, 2].map(coresOfSlot), reserved: [] }, 2);
  writeFileSync(join(lease, 'poll'), '0.1\n');
  writeFileSync(join(lease, 'report-seconds'), '30\n');
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const holdScript = `echo "$HUB_HEAVY_CORES" > "$1"; while [ ! -e "$2" ]; do sleep 0.05; done`;

const runGated = (
  command: ReadonlyArray<string>,
  env: Record<string, string> = {},
): Bun.Subprocess<'ignore', 'pipe', 'pipe'> =>
  Bun.spawn(['sh', GATE, lease, ...command], {
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });

const startHolder = (
  name: string,
): { announced: string; release: string; proc: Bun.Subprocess } => {
  const announced = join(work, `${name}.cores`);
  const release = join(work, `${name}.release`);
  const proc = runGated(['sh', '-c', holdScript, 'holder', announced, release]);
  return { announced, release, proc };
};

const until = async (condition: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
};

const coresOf = (slots: ReadonlyArray<number>): string =>
  slots.map((slot) => coresOfSlot(slot).join(',')).join(',');

describe('heavy core slots (gate.sh)', () => {
  test('High: slot allocation lets a lone run take two slots, a busy box one, and queues the next', async () => {
    const lone = startHolder('lone');
    await until(() => existsSync(lone.announced), 'the lone run to start');
    expect(readFileSync(lone.announced, 'utf8').trim()).toBe(coresOf([0, 1]));

    const second = startHolder('second');
    await until(() => existsSync(second.announced), 'the second run to start');
    expect(readFileSync(second.announced, 'utf8').trim()).toBe(coresOf([2]));

    const third = startHolder('third');
    await Bun.sleep(600);
    expect(existsSync(third.announced)).toBe(false);

    writeFileSync(second.release, '');
    await until(() => existsSync(third.announced), 'the queued run to start after a release');
    expect(readFileSync(third.announced, 'utf8').trim()).toBe(coresOf([2]));

    for (const holder of [lone, third]) writeFileSync(holder.release, '');
    await Promise.all([lone.proc.exited, second.proc.exited, third.proc.exited]);
  });

  test('High: a run admitted with others in line takes one slot, so the box serves three runs at once', async () => {
    const lone = startHolder('lone');
    await until(() => existsSync(lone.announced), 'the lone run to start');
    const second = startHolder('second');
    await until(() => existsSync(second.announced), 'the second run to start');
    const third = startHolder('third');
    const fourth = startHolder('fourth');
    await Bun.sleep(400);
    expect([existsSync(third.announced), existsSync(fourth.announced)]).toEqual([false, false]);

    writeFileSync(lone.release, '');
    await until(
      () => existsSync(third.announced) && existsSync(fourth.announced),
      'both queued runs after the lone run ended',
    );
    expect(
      [third, fourth].map(({ announced }) => readFileSync(announced, 'utf8').trim()).sort(),
    ).toEqual([coresOf([0]), coresOf([1])]);

    for (const holder of [second, third, fourth]) writeFileSync(holder.release, '');
    await Promise.all([lone, second, third, fourth].map(({ proc }) => proc.exited));
  });

  test('High: a run killed with SIGKILL frees its slots for the one waiting', async () => {
    const first = startHolder('first');
    await until(() => existsSync(first.announced), 'the first run to start');
    const second = startHolder('second');
    await until(() => existsSync(second.announced), 'the second run to start');
    const waiting = startHolder('waiting');
    await Bun.sleep(400);
    expect(existsSync(waiting.announced)).toBe(false);

    process.kill(first.proc.pid, 'SIGKILL');
    await until(() => existsSync(waiting.announced), 'the waiting run after the kill');

    for (const holder of [second, waiting]) writeFileSync(holder.release, '');
    await Promise.all([second.proc.exited, waiting.proc.exited]);
  });

  test('High: a run started inside a gated run takes no slot and so cannot deadlock on its parent', async () => {
    const blockers = [startHolder('a'), startHolder('b')];
    await until(() => blockers.every(({ announced }) => existsSync(announced)), 'blockers');
    const nested = runGated(['sh', '-c', 'echo inner'], { HUB_HEAVY_CORES: '0' });
    expect(await new Response(nested.stdout).text()).toBe('inner\n');
    for (const holder of blockers) writeFileSync(holder.release, '');
    await Promise.all(blockers.map(({ proc }) => proc.exited));
  });

  test("High: the run sees its own core count in the tools' variables and may keep a lower one it set", async () => {
    const printed = runGated(
      [
        'sh',
        '-c',
        'echo "$RUST_TEST_THREADS $NEXTEST_TEST_THREADS $CARGO_BUILD_JOBS $GOMAXPROCS $(nproc)"',
      ],
      { NEXTEST_TEST_THREADS: '1', CARGO_BUILD_JOBS: '99' },
    );
    const distinctCores = new Set(coresOf([0, 1]).split(',')).size;
    const count = coresOf([0, 1]).split(',').length;
    expect((await new Response(printed.stdout).text()).trim()).toBe(
      `${count} 1 ${count} ${count} ${distinctCores}`,
    );
  });

  test('Medium: a shim gates only the commands its tool lists and runs the real tool otherwise', async () => {
    const folder = join(work, 'bin');
    const realFolder = join(work, 'real');
    for (const dir of [folder, realFolder]) Bun.spawnSync(['mkdir', '-p', dir]);
    const real = join(realFolder, 'faketool');
    writeFileSync(real, '#!/bin/sh\necho "[${HUB_HEAVY_CORES-ungated}] $*"\n');
    chmodSync(real, 0o755);
    const shim = join(folder, 'faketool');
    writeFileSync(shim, shimScript('faketool', ['test ', 'run test'], folder, lease));
    chmodSync(shim, 0o755);
    const env = { PATH: `${folder}:${realFolder}:${process.env['PATH'] ?? ''}` };
    const outputOf = async (...args: Array<string>): Promise<string> =>
      (
        await new Response(Bun.spawn([shim, ...args], { env, stdout: 'pipe' }).stdout).text()
      ).trim();

    expect(await outputOf('test', 'x')).toBe(`[${coresOf([0, 1])}] test x`);
    expect(await outputOf('test')).toBe(`[${coresOf([0, 1])}] test`);
    expect(await outputOf('run', 'test:affected')).toBe(`[${coresOf([0, 1])}] run test:affected`);
    expect(await outputOf('build')).toBe('[ungated] build');
    expect(await outputOf()).toBe('[ungated]');
  });
});
