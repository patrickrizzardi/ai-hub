/*
 * Spots a hand-written wait loop in a Bash command: an `until` or `while` loop with a `sleep` in it.
 * Such a loop runs until the 30-minute limit when what it checks never happens (a job that died, a
 * marker that is never printed), and `pgrep -f X` inside it matches the waiting shell itself, so
 * its test never turns false. hub-wait does the same job and stops on idleness.
 *
 * It is a text check, not a shell parser: a quoted string or a command in `bash -c '…'` that holds
 * such a loop is refused as well, and the refusal says how to go on. Heredoc bodies (a commit
 * message, a file written with cat) are not part of the command and are not looked at.
 */

const WAIT_LOOP = /\b(?:until|while)\b[\s\S]*?\bsleep\b[\s\S]*?\bdone\b/;
const HEREDOC_START = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;

// The command without the bodies of its heredocs. O(length of the command).
export const withoutHeredocBodies = (command: string): string => {
  const kept: Array<string> = [];
  let delimiter: string | null = null;
  for (const line of command.split('\n')) {
    if (delimiter !== null) {
      if (line.trim() === delimiter) delimiter = null;
      continue;
    }
    kept.push(line);
    delimiter = HEREDOC_START.exec(line)?.[2] ?? null;
  }
  return kept.join('\n');
};

export const isWaitLoop = (command: string): boolean =>
  WAIT_LOOP.test(withoutHeredocBodies(command));

export const WAIT_LOOP_REFUSAL = [
  'Denied by the hub: this command contains a hand-written wait loop (until/while … sleep … done), so it did not run.',
  'Such a loop runs until the 30-minute limit when what it checks never happens, and `pgrep -f` inside it matches the waiting shell itself. Use hub-wait instead and send the command again:',
  '- wait for a process to end: hub-wait --pid PID',
  "- wait for a line in a log: hub-wait --log FILE --ok 'text that means done' --fail 'text that means failed' (add --pid PID to also return if that process ends)",
  "- wait until a check passes, such as a port or health endpoint that answers: hub-wait --until 'curl -fsS http://127.0.0.1:PORT/health' (add --pid PID to also return if that process ends)",
  'hub-wait returns on success, failure, the process ending, or when nothing has happened for 5 minutes, and shows the output that is new since the last look. Run `hub-wait` with no arguments for the full usage.',
  'If this loop is not a wait for something to finish (a retry that is the point of a script), put it in a script file and run the file.',
].join('\n');
