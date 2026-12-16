import { quoteArgv } from './shellQuote';

/*
 * A detached run of the ssh tool (card #427): the command is started on the server so that it
 * outlives the connection that started it, and its result is read later, by the hub that started it
 * or by one started after it. Everything here is the text of the commands the hub sends, and the
 * reading of what they answer; nothing connects (directSsh.ts sends them).
 *
 * The job lives in a folder of its own under the SSH user's `$HOME/.cache/chief-hub-jobs/<jobId>`
 * (mode 700, umask 077), made by the launcher and removed by the hub once it holds the result:
 *   command  the command line as the agent wrote it
 *   pid      the runner's process id; a job whose runner is gone and left no `done` was killed
 *   out/err  the command's standard output and error, each cut at `maxBytes + 1` bytes by `head`:
 *            the byte past the cap is how the reader knows the cap was passed. Once `head` has
 *            stopped, the command's next write ends it with SIGPIPE, as the attached run ends one
 *            at the cap
 *   code     the command's exit status, written when it ended
 *   done     made last, empty: the job has ended and the other files are complete
 * A job folder with no `done` is running; no folder at all is a job that was never started.
 *
 * The launcher, the runner and the readers are POSIX `sh` scripts handed to `sh -c`, so the SSH
 * user's login shell (which may not be POSIX) only has to run one quoted `sh` command. The agent's
 * command line goes to the server base64 encoded: a quote-heavy 64 KiB command would otherwise
 * outgrow the 128 KiB a single argument may hold once quoted. The job id is made by the hub (a
 * UUID), checked here and never text from an agent.
 */

const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isJobId = (text: string): boolean => JOB_ID_PATTERN.test(text);

export const newJobId = (): string => crypto.randomUUID();

// Where the folders are, from the SSH user's home (inside a double-quoted shell word).
const JOBS_FOLDER = '$HOME/.cache/chief-hub-jobs';

const jobPath = (jobId: string): string => {
  if (!isJobId(jobId)) throw new Error('a detached job id must be a lowercase UUID');
  return `${JOBS_FOLDER}/${jobId}`;
};

const asShellCommand = (script: string): string => quoteArgv(['sh', '-c', script]);

/*
 * The runner: started by the launcher with the job folder as its argument. It runs the command in
 * the SSH user's login shell (as the attached run does) with no standard input, and keeps each of
 * its two streams in its own file through `head -c`. The braces swap descriptors so that stderr goes
 * to the first pipe and stdout, through descriptor 3, to the second; the exit status is written from
 * inside the left side of the first pipe, where `$?` is still the command's.
 */
const runnerScript = (maxBytes: number): string =>
  [
    'job=$1',
    'echo $$ > "$job/pid"',
    `{ { "\${SHELL:-/bin/sh}" -c "$(cat "$job/command")" 3>&-; echo $? > "$job/code"; } 2>&1 1>&3 | head -c ${maxBytes + 1} > "$job/err"; } 3>&1 | head -c ${maxBytes + 1} > "$job/out"`,
    ': > "$job/done"',
  ].join('\n');

/*
 * The line that starts the job and returns at once: exit 0 means the job is running on its own
 * (setsid where the server has it, nohup where not, standard input, output and error all taken off
 * the connection so ssh can end). Any other exit means nothing was started, and the folder it made
 * is removed. O(n) time and memory in the command.
 */
export const launchCommand = (jobId: string, commandLine: string, maxBytes: number): string => {
  const folder = jobPath(jobId);
  const encoded = Buffer.from(commandLine, 'utf8').toString('base64');
  return asShellCommand(
    [
      'set -e',
      'umask 077',
      `mkdir -p "${JOBS_FOLDER}"`,
      `job="${folder}"`,
      'mkdir "$job"',
      'started=no',
      `trap '[ "$started" = yes ] || rm -rf "$job"' EXIT`,
      `printf %s '${encoded}' | base64 -d > "$job/command"`,
      `runner='${runnerScript(maxBytes)}'`,
      'if command -v setsid >/dev/null 2>&1; then wrap=setsid; else wrap=nohup; fi',
      '$wrap sh -c "$runner" sh "$job" </dev/null >/dev/null 2>&1 &',
      'started=yes',
    ].join('\n'),
  );
};

export type JobState =
  | { kind: 'running' }
  // the job's folder is not there: it was never started, or somebody removed it
  | { kind: 'missing' }
  // the runner is gone and left no result: the job was killed, or the server restarted under it
  | { kind: 'lost' }
  | { kind: 'done'; exitCode: number };

// The line that says what became of the job: `running`, `missing`, `lost` or `done <exit code>`.
export const statusCommand = (jobId: string): string =>
  asShellCommand(
    [
      `job="${jobPath(jobId)}"`,
      'finished() { [ -e "$job/done" ] && [ -r "$job/code" ]; }',
      'if finished; then echo "done $(cat "$job/code")"',
      'elif [ ! -d "$job" ]; then echo missing',
      'elif [ -r "$job/pid" ] && ! kill -0 "$(cat "$job/pid")" 2>/dev/null; then',
      '  if finished; then echo "done $(cat "$job/code")"; else echo lost; fi',
      'else echo running',
      'fi',
    ].join('\n'),
  );

export const parseJobState = (stdout: string): JobState | null => {
  const line = stdout.trim();
  if (line === 'running' || line === 'missing' || line === 'lost') return { kind: line };
  const done = /^done (\d{1,3})$/.exec(line);
  return done?.[1] === undefined ? null : { kind: 'done', exitCode: Number(done[1]) };
};

// What the job's command wrote to one stream, as the job folder holds it (cut at maxBytes + 1).
export const readStreamCommand = (jobId: string, stream: 'out' | 'err'): string =>
  asShellCommand(`cat "${jobPath(jobId)}/${stream}"`);

// Removes the job folder once its result is held.
export const removeJobCommand = (jobId: string): string =>
  asShellCommand(`rm -rf "${jobPath(jobId)}"`);

// Job ids the hub is starting in this process: the collector leaves their rows alone, since the
// folder they name is not there until the launcher has run.
const starting = new Set<string>();

export const markJobStarting = (jobId: string): void => {
  starting.add(jobId);
};

export const markJobStarted = (jobId: string): void => {
  starting.delete(jobId);
};

export const isJobStarting = (jobId: string): boolean => starting.has(jobId);
