import { describe, expect, test } from 'bun:test';
import { PROBE_MAX_LINES, planProbe, probeNames } from './probes';
import { quoteArgv } from './shellQuote';

/*
 * The probe registry (probes.ts). High tier (untrusted input that becomes a command on a user's
 * server; the observe level rests on it): the probe set is exactly the card's list, each probe builds
 * the argv it names, every argument that could be syntax or an option is refused by name, and the
 * quoted line carries no argument as shell syntax.
 */

const argvOf = (name: string, args?: unknown): Array<string> => {
  const planned = planProbe(name, args);
  if (!planned.ok) throw planned.error;
  return planned.value.argv;
};

const refusalOf = (name: string, args?: unknown): string => {
  const planned = planProbe(name, args);
  if (planned.ok) throw new Error(`${name} was accepted: ${planned.value.argv.join(' ')}`);
  return planned.error.message;
};

describe('the registry', () => {
  // Bug caught: a probe dropped or added without the card's say-so.
  test('holds the eight probes and no others', () => {
    expect(probeNames()).toEqual([
      'ports',
      'services',
      'service-status',
      'unit-logs',
      'containers',
      'container-logs',
      'disk',
      'processes',
    ]);
  });

  // Bug caught: a probe that builds another command than the one it is named for.
  test('each probe builds its command', () => {
    expect(argvOf('ports')).toEqual(['ss', '-tlnp']);
    expect(argvOf('services')).toEqual(['systemctl', 'list-units', '--type=service', '--no-pager']);
    expect(argvOf('service-status', { unit: 'nginx.service' })).toEqual([
      'systemctl',
      'status',
      '--no-pager',
      'nginx.service',
    ]);
    expect(argvOf('unit-logs', { unit: 'ssh@host.service', lines: 20 })).toEqual([
      'journalctl',
      '--no-pager',
      '-u',
      'ssh@host.service',
      '-n',
      '20',
    ]);
    expect(argvOf('containers')).toEqual(['docker', 'ps', '--all']);
    expect(argvOf('container-logs', { container: 'web-1', lines: 5 })).toEqual([
      'docker',
      'logs',
      '--tail',
      '5',
      'web-1',
    ]);
    expect(argvOf('disk')).toEqual(['df', '-h']);
    expect(argvOf('processes')).toEqual(['ps', 'aux']);
  });

  // Bug caught: a missing line count that reads the whole journal, or the cap not holding.
  test('a line count defaults and is capped', () => {
    expect(argvOf('unit-logs', { unit: 'a.service' }).slice(-1)).toEqual(['100']);
    expect(argvOf('unit-logs', { unit: 'a.service', lines: PROBE_MAX_LINES }).slice(-1)).toEqual([
      String(PROBE_MAX_LINES),
    ]);
    for (const lines of [0, -1, PROBE_MAX_LINES + 1, 1.5, '10']) {
      expect(refusalOf('unit-logs', { unit: 'a.service', lines })).toContain('lines');
    }
  });
});

describe('refusals', () => {
  // Bug caught: an unknown probe name running something, or its refusal not saying what exists.
  test('an unknown probe is refused naming the probes there are', () => {
    const message = refusalOf('shell', { command: 'id' });
    expect(message).toContain('"shell"');
    expect(message).toContain('ports, services');
  });

  // Bug caught: an argument that is shell syntax or an option of the program, a missing required
  // argument, or an argument the probe does not take.
  test('bad arguments are refused naming the argument', () => {
    const hostile = [
      '-x',
      '--all',
      '; rm -rf ~',
      '$(id)',
      '`id`',
      'a b',
      'a\nb',
      "a'b",
      '',
      'a'.repeat(129),
    ];
    for (const unit of hostile) {
      expect(refusalOf('service-status', { unit })).toContain('unit');
      expect(refusalOf('unit-logs', { unit, lines: 5 })).toContain('unit');
    }
    for (const container of [...hostile, '.hidden', '_x']) {
      expect(refusalOf('container-logs', { container })).toContain('container');
    }
    expect(refusalOf('service-status', {})).toContain('unit');
    expect(refusalOf('service-status', { unit: 5 })).toContain('unit');
    expect(refusalOf('service-status', { unit: 'a.service', extra: 'x' })).toContain('extra');
    expect(refusalOf('ports', { path: '/etc' })).toContain('path');
    expect(refusalOf('disk', 'df -h')).toContain('disk');
  });

  // Bug caught: a value that passes the pattern but still reaches the shell as syntax.
  test('accepted arguments stay one quoted word each', () => {
    const line = quoteArgv(argvOf('container-logs', { container: 'web_1.v2-x', lines: 7 }));
    expect(line).toBe("'docker' 'logs' '--tail' '7' 'web_1.v2-x'");
  });
});
