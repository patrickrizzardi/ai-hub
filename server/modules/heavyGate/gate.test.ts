import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedCpusFromStatus } from './layout';
import { HEAVY_GATE_DIR, shimScript } from './shims';
import { writeSlotFiles } from './slots';
import { until as pollUntil } from '../../test/polling';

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
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const holdScript = `echo "$HUB_HEAVY_CORES" > "$1.staging" && mv "$1.staging" "$1"; while [ ! -e "$2" ]; do sleep 0.05; done`;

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

const until = (condition: () => boolean, what: string): Promise<void> =>
  pollUntil(condition, { timeoutMs: 8000, intervalMs: 25, what });

const collectStderr = (proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>): (() => string) => {
  let text = '';
  void (async () => {
    for await (const chunk of proc.stderr) text += new TextDecoder().decode(chunk);
  })();
  return () => text;
};

const coresOf = (slots: ReadonlyArray<number>): string =>
  slots.map((slot) => coresOfSlot(slot).join(',')).join(',');

describe('heavy core slots (gate.sh)', () => {
  test('High: a lone run gets one slot instead of two, or a second run is handed cores a holder pins', async () => {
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

  test('High: a run admitted with others in line grabs a second slot, so the box serves two runs instead of three', async () => {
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

  test('High: a SIGKILLed run keeps its slots and the run in line never starts', async () => {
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

  test('High: a gated run that starts a gated run queues behind its own parent and deadlocks', async () => {
    const other = startHolder('other');
    await until(() => existsSync(other.announced), 'the other run to start');
    const nested = runGated([
      'sh',
      '-c',
      'sh "$1" "$2" sh -c \'echo "inner $HUB_HEAVY_CORES"\'; echo "outer $HUB_HEAVY_CORES"',
      'parent',
      GATE,
      lease,
    ]);
    const lines = (await new Response(nested.stdout).text()).trim().split('\n');
    const [innerLine = '', outerLine = ''] = lines;
    expect(innerLine.replace('inner ', '')).toBe(outerLine.replace('outer ', ''));
    expect(outerLine).toBe(`outer ${coresOf([2])}`);
    writeFileSync(other.release, '');
    await other.proc.exited;
  });

  test('High: queued runs start out of arrival order and a late arrival jumps the line', async () => {
    writeFileSync(join(lease, 'max'), '1\n');
    const holders = [startHolder('h0'), startHolder('h1'), startHolder('h2')];
    await until(() => holders.every(({ announced }) => existsSync(announced)), 'the box to fill');
    const orderLog = join(work, 'order.log');
    const queued: Array<{ name: string; proc: Bun.Subprocess }> = [];
    for (const name of ['w0', 'w1', 'w2']) {
      const proc = runGated([
        'sh',
        '-c',
        'echo "$1" >> "$2"; while [ ! -e "$3" ]; do sleep 0.05; done',
        'queued',
        name,
        orderLog,
        join(work, `${name}.release`),
      ]);
      queued.push({ name, proc });
      let noticeText = '';
      void (async () => {
        for await (const chunk of proc.stderr) noticeText += new TextDecoder().decode(chunk);
      })();
      await until(
        () => noticeText.includes('waiting in line'),
        `run ${name} to say it waits in line`,
      );
    }
    expect(existsSync(orderLog)).toBe(false);
    const startedNames = (): Array<string> =>
      existsSync(orderLog) ? readFileSync(orderLog, 'utf8').trim().split('\n') : [];
    for (const [position, holder] of holders.entries()) {
      writeFileSync(holder.release, '');
      await until(() => startedNames().length > position, `queued run ${position} to start`);
    }
    for (const { name } of queued) writeFileSync(join(work, `${name}.release`), '');
    await Promise.all([...holders, ...queued].map(({ proc }) => proc.exited));
    expect(startedNames()).toEqual(['w0', 'w1', 'w2']);
  });

  test('High: queued runs swap places when the line waits for several seconds', async () => {
    writeFileSync(join(lease, 'max'), '1\n');
    const holders = [startHolder('h0'), startHolder('h1'), startHolder('h2')];
    await until(() => holders.every(({ announced }) => existsSync(announced)), 'the box to fill');
    const orderLog = join(work, 'order.log');
    const queued: Array<{ name: string; proc: Bun.Subprocess }> = [];
    for (const name of ['w0', 'w1', 'w2']) {
      const proc = runGated([
        'sh',
        '-c',
        'echo "$1" >> "$2"; while [ ! -e "$3" ]; do sleep 0.05; done',
        'queued',
        name,
        orderLog,
        join(work, `${name}.release`),
      ]);
      queued.push({ name, proc });
      const stderrText = collectStderr(proc);
      await until(
        () => stderrText().includes('waiting in line'),
        `run ${name} to say it waits in line`,
      );
    }
    await Bun.sleep(3500);
    expect(existsSync(orderLog)).toBe(false);
    const startedNames = (): Array<string> =>
      existsSync(orderLog) ? readFileSync(orderLog, 'utf8').trim().split('\n') : [];
    for (const [position, holder] of holders.entries()) {
      writeFileSync(holder.release, '');
      await until(() => startedNames().length > position, `queued run ${position} to start`);
    }
    for (const { name } of queued) writeFileSync(join(work, `${name}.release`), '');
    await Promise.all([...holders, ...queued].map(({ proc }) => proc.exited));
    expect(startedNames()).toEqual(['w0', 'w1', 'w2']);
  });

  test('High: a hub restart while slots are held hands the held cores to a new run', async () => {
    const lone = startHolder('lone');
    await until(() => existsSync(lone.announced), 'the lone run to start');
    expect(readFileSync(lone.announced, 'utf8').trim()).toBe(coresOf([0, 1]));

    writeSlotFiles(lease, { slots: [0, 1, 2].map(coresOfSlot), reserved: [] }, 2);

    const second = startHolder('second');
    await until(() => existsSync(second.announced), 'the second run to start');
    expect(readFileSync(second.announced, 'utf8').trim()).toBe(coresOf([2]));
    const third = startHolder('third');
    await Bun.sleep(600);
    expect(existsSync(third.announced)).toBe(false);

    for (const holder of [lone, second, third]) writeFileSync(holder.release, '');
    await Promise.all([lone.proc.exited, second.proc.exited, third.proc.exited]);
  });

  test('High: two runs hold the same core at once when slots overlap', async () => {
    const eventLog = join(work, 'events.log');
    const runs = Array.from({ length: 9 }, () =>
      runGated([
        'sh',
        '-c',
        'echo "start $HUB_HEAVY_CORES" >> "$1"; sleep 0.15; echo "end $HUB_HEAVY_CORES" >> "$1"',
        'overlap',
        eventLog,
      ]),
    );
    await Promise.all(runs.map(({ exited }) => exited));
    const heldCores = new Set<string>();
    let startedRuns = 0;
    for (const event of readFileSync(eventLog, 'utf8').trim().split('\n')) {
      const [kind = '', coreList = ''] = event.split(' ');
      const cores = coreList.split(',');
      if (kind === 'start') {
        startedRuns += 1;
        for (const core of cores) {
          expect(heldCores.has(core)).toBe(false);
          heldCores.add(core);
        }
      } else {
        for (const core of cores) heldCores.delete(core);
      }
    }
    expect(startedRuns).toBe(9);
  });

  test.each([
    ['unset', undefined, '2'],
    ['higher than the slots', '99', '2'],
    ['equal to the slots', '2', '2'],
    ['lower than the slots', '1', '1'],
    ['not a number', 'many', '2'],
    ['empty', '', '2'],
  ])(
    'High: a project value %s for each tool variable is raised above its slots or lowered wrongly',
    async (_label, projectValue, expected) => {
      const variables = [
        'RUST_TEST_THREADS',
        'NEXTEST_TEST_THREADS',
        'CARGO_BUILD_JOBS',
        'GOMAXPROCS',
      ];
      const env =
        projectValue === undefined
          ? {}
          : Object.fromEntries(variables.map((name) => [name, projectValue]));
      const printed = runGated(
        ['sh', '-c', `echo ${variables.map((name) => `"\${${name}-unset}"`).join(' ')}`],
        env,
      );
      expect((await new Response(printed.stdout).text()).trim()).toBe(
        variables.map(() => expected).join(' '),
      );
    },
  );

  test("High: a gated run is left with its core count in the tools' variables, or with one raised above its slots", async () => {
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

  test('Medium: a shim gates the wrong commands, or runs itself instead of the real tool', async () => {
    const folder = join(work, 'bin');
    const realFolder = join(work, 'real');
    for (const dir of [folder, realFolder]) Bun.spawnSync(['mkdir', '-p', dir]);
    const real = join(realFolder, 'faketool');
    writeFileSync(real, '#!/bin/sh\necho "[${HUB_HEAVY_CORES-ungated}] $*"\n');
    chmodSync(real, 0o755);
    const shim = join(folder, 'faketool');
    writeFileSync(
      shim,
      shimScript('faketool', ['test *', 'run test', 'run test:*'], { folder, leaseDir: lease }),
    );
    chmodSync(shim, 0o755);
    const env = { PATH: `${folder}:${realFolder}:${process.env['PATH'] ?? ''}` };
    const outputOf = async (...args: Array<string>): Promise<string> =>
      (
        await new Response(Bun.spawn([shim, ...args], { env, stdout: 'pipe' }).stdout).text()
      ).trim();

    expect(await outputOf('test', 'x')).toBe(`[${coresOf([0, 1])}] test x`);
    expect(await outputOf('test')).toBe(`[${coresOf([0, 1])}] test`);
    expect(await outputOf('run', 'test:affected')).toBe(`[${coresOf([0, 1])}] run test:affected`);
    expect(await outputOf('run', 'test')).toBe(`[${coresOf([0, 1])}] run test`);
    expect(await outputOf('run', 'testbed')).toBe('[ungated] run testbed');
    expect(await outputOf('run', 'test-ui')).toBe('[ungated] run test-ui');
    expect(await outputOf('testing')).toBe('[ungated] testing');
    expect(await outputOf('build')).toBe('[ungated] build');
    expect(await outputOf()).toBe('[ungated]');
  });

  test('Medium: a shim queues a help or version call of a tool it gates entirely', async () => {
    const folder = join(work, 'bin');
    const realFolder = join(work, 'real');
    for (const dir of [folder, realFolder]) Bun.spawnSync(['mkdir', '-p', dir]);
    writeFileSync(
      join(realFolder, 'faketool'),
      '#!/bin/sh\necho "[${HUB_HEAVY_CORES-ungated}] $*"\n',
    );
    chmodSync(join(realFolder, 'faketool'), 0o755);
    const shim = join(folder, 'faketool');
    writeFileSync(
      shim,
      shimScript('faketool', ['*'], {
        folder,
        leaseDir: lease,
        ungatedFirstArguments: ['--help', '--version'],
      }),
    );
    chmodSync(shim, 0o755);
    const env = { PATH: `${folder}:${realFolder}:${process.env['PATH'] ?? ''}` };
    const outputOf = async (...args: Array<string>): Promise<string> =>
      (
        await new Response(Bun.spawn([shim, ...args], { env, stdout: 'pipe' }).stdout).text()
      ).trim();
    expect(await outputOf('--help')).toBe('[ungated] --help');
    expect(await outputOf('--version')).toBe('[ungated] --version');
    expect(await outputOf('tests/')).toBe(`[${coresOf([0, 1])}] tests/`);
  });

  test('High: a queued run says it waits and when it starts, and prints nothing in between, or the idle watch never returns its call', async () => {
    writeFileSync(join(lease, 'max'), '1\n');
    const holders = [startHolder('h0'), startHolder('h1'), startHolder('h2')];
    await until(() => holders.every(({ announced }) => existsSync(announced)), 'the box to fill');
    const slotZeroHolder = holders.find(
      ({ announced }) => readFileSync(announced, 'utf8').trim() === coresOf([0]),
    );
    const heard = (proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>): { text: () => string } => {
      let text = '';
      void (async () => {
        for await (const chunk of proc.stderr) text += new TextDecoder().decode(chunk);
      })();
      return { text: () => text };
    };
    const first = runGated(['sh', '-c', 'exit 0']);
    const firstHeard = heard(first);
    await until(() => firstHeard.text().includes('\n'), 'the first run to join the line');
    const second = runGated(['sh', '-c', 'exit 0']);
    const secondHeard = heard(second);
    await until(() => secondHeard.text().includes('\n'), 'the second run to join the line');
    await Bun.sleep(3500);

    writeFileSync(slotZeroHolder?.release ?? '', '');
    await first.exited;
    await second.exited;
    expect(firstHeard.text().trim().split('\n')).toEqual([
      'hub: waiting in line for a core slot (0 ahead)',
      `hub: started on cores ${coresOf([0])}`,
    ]);
    expect(secondHeard.text().trim().split('\n')).toEqual([
      'hub: waiting in line for a core slot (1 ahead)',
      `hub: started on cores ${coresOf([0])}`,
    ]);

    const lone = runGated(['sh', '-c', 'exit 0']);
    await lone.exited;
    expect(await new Response(lone.stderr).text()).toBe('');
    for (const holder of [holders[0], holders[1], holders[2]]) {
      writeFileSync(holder?.release ?? '', '');
    }
    await Promise.all(holders.map(({ proc }) => proc.exited));
  });

  test('Medium: a shim started by name loops on itself or drops the real tool arguments and exit code', async () => {
    const folder = join(work, 'bin');
    const realFolder = join(work, 'real');
    for (const dir of [folder, realFolder]) Bun.spawnSync(['mkdir', '-p', dir]);
    writeFileSync(join(realFolder, 'faketool'), '#!/bin/sh\nprintf "<%s>" "$@"; echo; exit 7\n');
    chmodSync(join(realFolder, 'faketool'), 0o755);
    writeFileSync(
      join(folder, 'faketool'),
      shimScript('faketool', ['test *'], { folder, leaseDir: lease }),
    );
    chmodSync(join(folder, 'faketool'), 0o755);
    const run = Bun.spawn(['faketool', 'test', 'two words', "it's"], {
      env: { PATH: `${folder}:${realFolder}:${process.env['PATH'] ?? ''}` },
      stdout: 'pipe',
    });
    expect(await new Response(run.stdout).text()).toBe("<test><two words><it's>\n");
    expect(await run.exited).toBe(7);
  });

  test("High: a shim runs a project's own tool from the working folder or its own sh in place of the gate", async () => {
    const folder = join(work, 'bin');
    const realFolder = join(work, 'real');
    const project = join(work, 'project');
    const planted = join(project, 'node_modules', '.bin');
    for (const dir of [folder, realFolder, planted]) Bun.spawnSync(['mkdir', '-p', dir]);
    const executable = (path: string, text: string): void => {
      writeFileSync(path, text);
      chmodSync(path, 0o755);
    };
    executable(join(realFolder, 'faketool'), '#!/bin/sh\necho "real on $HUB_HEAVY_CORES"\n');
    executable(join(project, 'faketool'), '#!/bin/sh\necho planted tool\n');
    for (const helper of ['sh', 'flock', 'taskset']) {
      executable(join(planted, helper), '#!/bin/sh\necho planted helper\n');
    }
    executable(
      join(folder, 'faketool'),
      shimScript('faketool', ['test *'], { folder, leaseDir: lease }),
    );
    const run = Bun.spawn(['faketool', 'test'], {
      cwd: project,
      env: { PATH: `${folder}::${planted}:.:${realFolder}:${process.env['PATH'] ?? ''}` },
      stdout: 'pipe',
    });
    const timer = setTimeout(() => run.kill(), 8000);
    expect(await new Response(run.stdout).text()).toBe(`real on ${coresOf([0, 1])}\n`);
    clearTimeout(timer);
    expect(await run.exited).toBe(0);
  });

  test('Medium: a shim with no real tool on PATH runs itself or exits without saying so', async () => {
    const folder = join(work, 'bin');
    Bun.spawnSync(['mkdir', '-p', folder]);
    writeFileSync(
      join(folder, 'nosuchtool'),
      shimScript('nosuchtool', ['test *'], { folder, leaseDir: lease }),
    );
    chmodSync(join(folder, 'nosuchtool'), 0o755);
    const run = Bun.spawn(['nosuchtool', 'test'], {
      env: { PATH: `${folder}:${process.env['PATH'] ?? ''}` },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(await run.exited).toBe(127);
    expect(await new Response(run.stderr).text()).toContain('nosuchtool is not on PATH');
  });
});
