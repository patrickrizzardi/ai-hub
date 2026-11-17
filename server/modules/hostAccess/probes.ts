import * as v from 'valibot';
import { objectMessage } from '../../../shared/validation/Secret';
import { HostAccessError, fail, parseInput, succeed } from './errors';
import type { HostAccessResult } from './errors';

/*
 * The probe registry: the only commands an agent with observe access can run on a server
 * (claude/tools/sshProbe.ts, sessions/hubSsh.ts). A probe is a name, a schema for its arguments and
 * a builder that turns the checked arguments into an argv. The argv is quoted word by word when it is
 * sent (shellQuote.ts, directSsh.ts), so no argument is ever shell syntax, and each argument schema
 * also keeps a value from starting with `-`, so none is read as an option of the program either.
 *
 * To add a probe, add one entry to `probeList` below: nothing else changes. The tool's description
 * (probeCatalogText) and the log label are built from the registry.
 *
 * A name or an argument outside its entry is refused by name here, before anything is logged or run.
 */

export const PROBE_MAX_LINES = 1000;
export const PROBE_DEFAULT_LINES = 100;

// A systemd unit name, as `systemctl` takes it (letters, digits and : - _ . @ \), not starting
// with a dash; 128 characters at most.
const UNIT_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_.@:\\-]{0,127}$/;
// A docker container name or id: letters, digits, _ . -, starting with a letter or digit.
const CONTAINER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

const unitSchema = v.pipe(
  v.string('Must be a unit name'),
  v.regex(
    UNIT_PATTERN,
    'Must be a systemd unit name such as nginx.service (at most 128 characters)',
  ),
);
const containerSchema = v.pipe(
  v.string('Must be a container name or id'),
  v.regex(
    CONTAINER_PATTERN,
    'Must be a docker container name or id: letters, digits, _ . - (at most 128 characters)',
  ),
);
const linesSchema = v.optional(
  v.pipe(
    v.number('Must be a number of lines'),
    v.integer('Must be a whole number of lines'),
    v.minValue(1, `Must be from 1 to ${PROBE_MAX_LINES}`),
    v.maxValue(PROBE_MAX_LINES, `Must be from 1 to ${PROBE_MAX_LINES}`),
  ),
  PROBE_DEFAULT_LINES,
);

interface ArgumentNote {
  name: string;
  note: string;
}

export interface Probe {
  name: string;
  // what it shows, one line, for the tool's description
  summary: string;
  // its arguments, for the tool's description; empty for a probe with none
  argumentNotes: ReadonlyArray<ArgumentNote>;
  // the argv a call runs and the label the command log keeps, or the refusal naming the bad argument
  plan: (input: unknown) => HostAccessResult<{ argv: Array<string>; label: string }>;
}

const noArguments = v.strictObject({}, objectMessage);

const defineProbe = <
  TArguments extends v.GenericSchema<Record<string, unknown>, Record<string, unknown>>,
>(definition: {
  name: string;
  summary: string;
  argumentNotes: ReadonlyArray<ArgumentNote>;
  schema: TArguments;
  build: (args: v.InferOutput<TArguments>) => Array<string>;
}): Probe => ({
  name: definition.name,
  summary: definition.summary,
  argumentNotes: definition.argumentNotes,
  plan: (input) => {
    const parsed = parseInput(definition.schema, input);
    if (!parsed.ok) return parsed;
    const args = parsed.value;
    const given = Object.entries(args).map(([argName, value]) => `${argName}=${String(value)}`);
    return succeed({ argv: definition.build(args), label: [definition.name, ...given].join(' ') });
  },
});

const lines = {
  name: 'lines',
  note: `optional, from 1 to ${PROBE_MAX_LINES}, default ${PROBE_DEFAULT_LINES}`,
};
const unitNote = { name: 'unit', note: 'a systemd unit name such as nginx.service' };

const probeList: ReadonlyArray<Probe> = [
  defineProbe({
    name: 'ports',
    summary: 'the TCP ports listening, with the process that holds each',
    argumentNotes: [],
    schema: noArguments,
    build: () => ['ss', '-tlnp'],
  }),
  defineProbe({
    name: 'services',
    summary: 'the systemd services and their state',
    argumentNotes: [],
    schema: noArguments,
    build: () => ['systemctl', 'list-units', '--type=service', '--no-pager'],
  }),
  defineProbe({
    name: 'service-status',
    summary: "one systemd service's status and its latest log lines",
    argumentNotes: [unitNote],
    schema: v.strictObject({ unit: unitSchema }, objectMessage),
    build: ({ unit }) => ['systemctl', 'status', '--no-pager', unit],
  }),
  defineProbe({
    name: 'unit-logs',
    summary: "the last lines of one systemd unit's journal",
    argumentNotes: [unitNote, lines],
    schema: v.strictObject({ unit: unitSchema, lines: linesSchema }, objectMessage),
    build: ({ unit, lines: lineCount }) => [
      'journalctl',
      '--no-pager',
      '-u',
      unit,
      '-n',
      String(lineCount),
    ],
  }),
  defineProbe({
    name: 'containers',
    summary: 'the docker containers, running and stopped',
    argumentNotes: [],
    schema: noArguments,
    build: () => ['docker', 'ps', '--all'],
  }),
  defineProbe({
    name: 'container-logs',
    summary: "the last lines of one docker container's log",
    argumentNotes: [
      { name: 'container', note: 'a container name or id as `containers` shows it' },
      lines,
    ],
    schema: v.strictObject({ container: containerSchema, lines: linesSchema }, objectMessage),
    build: ({ container, lines: lineCount }) => [
      'docker',
      'logs',
      '--tail',
      String(lineCount),
      container,
    ],
  }),
  defineProbe({
    name: 'disk',
    summary: 'the disk space used and free on each filesystem',
    argumentNotes: [],
    schema: noArguments,
    build: () => ['df', '-h'],
  }),
  defineProbe({
    name: 'processes',
    summary: 'every process with its owner, CPU and memory',
    argumentNotes: [],
    schema: noArguments,
    build: () => ['ps', 'aux'],
  }),
];

const probesByName = new Map(probeList.map((probe) => [probe.name, probe]));

export const probeNames = (): Array<string> => probeList.map((probe) => probe.name);

// The registry as the tool's description lists it, one line per probe.
export const probeCatalogText = (): string =>
  probeList
    .map((probe) => {
      const args =
        probe.argumentNotes.length === 0
          ? 'no args'
          : `args ${probe.argumentNotes.map(({ name, note }) => `${name} (${note})`).join(', ')}`;
      return `- ${probe.name}: ${probe.summary}; ${args}`;
    })
    .join('\n');

/*
 * The argv and the log label of one call: the probe by name with its arguments checked, or the
 * refusal naming the unknown probe (and the ones there are) or each bad argument. O(1).
 */
export const planProbe = (
  name: string,
  args: unknown,
): HostAccessResult<{ name: string; argv: Array<string>; label: string }> => {
  const probe = probesByName.get(name);
  if (probe === undefined) {
    return fail(
      new HostAccessError(
        `there is no probe named "${name}". The probes are: ${probeNames().join(', ')}`,
        'invalid',
      ),
    );
  }
  const planned = probe.plan(args ?? {});
  if (!planned.ok) {
    const { issues } = planned.error;
    return fail(
      new HostAccessError(
        `the arguments of probe "${name}" are refused: ${issues
          .map((issue) => (issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`))
          .join('; ')}`,
        'invalid',
        { issues },
      ),
    );
  }
  return succeed({ name, ...planned.value });
};
