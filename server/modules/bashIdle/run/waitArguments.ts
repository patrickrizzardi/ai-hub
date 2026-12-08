import { HUB_WAIT_USAGE } from './messages';

export interface WaitArguments {
  pid: number | null;
  file: string | null;
  ok: RegExp | null;
  fail: RegExp | null;
  until: string | null;
}

export type ParsedWait = { kind: 'run'; wait: WaitArguments } | { kind: 'error'; message: string };

const VALUE_FLAGS = ['--pid', '--file', '--log', '--ok', '--fail', '--until'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

const isValueFlag = (argument: string): argument is ValueFlag =>
  VALUE_FLAGS.some((flag) => flag === argument);

const failure = (message: string): ParsedWait => ({
  kind: 'error',
  message: `hub-wait: ${message}\n${HUB_WAIT_USAGE}`,
});

// The flags and their values, or the mistake in words.
const flagValues = (argv: ReadonlyArray<string>): Map<ValueFlag, string> | string => {
  const given = new Map<ValueFlag, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index] ?? '';
    const value = argv[index + 1];
    if (!isValueFlag(flag)) return `unknown argument "${flag}"`;
    if (value === undefined) return `${flag} needs a value`;
    if (given.has(flag)) return `${flag} was given twice`;
    given.set(flag, value);
  }
  return given;
};

// The pattern of a flag, null when it is not given, or the mistake in words.
const patternOf = (
  given: Map<ValueFlag, string>,
  flag: '--ok' | '--fail',
): RegExp | string | null => {
  const source = given.get(flag);
  if (source === undefined) return null;
  try {
    return new RegExp(source);
  } catch {
    return `${flag} is not a valid regular expression: ${source}`;
  }
};

// The process id of --pid, null when it is not given, or the mistake in words.
const pidOf = (given: Map<ValueFlag, string>): number | string | null => {
  const text = given.get('--pid');
  if (text === undefined) return null;
  const pid = Number(text);
  return Number.isInteger(pid) && pid > 1
    ? pid
    : `--pid must be a process id above 1, got "${text}"`;
};

// Reads the arguments of `hub-wait`; the mistake is returned in words, never thrown.
export const parseWaitArguments = (argv: ReadonlyArray<string>): ParsedWait => {
  const given = flagValues(argv);
  if (typeof given === 'string') return failure(given);
  if (given.has('--file') && given.has('--log')) return failure('give --file or --log, not both');
  const pid = pidOf(given);
  const ok = patternOf(given, '--ok');
  const failPattern = patternOf(given, '--fail');
  if (typeof pid === 'string') return failure(pid);
  if (typeof ok === 'string') return failure(ok);
  if (typeof failPattern === 'string') return failure(failPattern);
  const file = given.get('--file') ?? given.get('--log') ?? null;
  const until = given.get('--until') ?? null;
  if (pid === null && file === null && until === null) {
    return failure('give at least one of --pid, --file/--log, --until');
  }
  return {
    kind: 'run',
    wait: { pid, file, ok, fail: failPattern, until },
  };
};
