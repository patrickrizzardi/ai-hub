import type { HostCommandOutputChunk } from '../../../shared/validation/HostCommand';
import { publishRowUpdated } from '../library/rowUpdated';
import type { Redactor } from '../secrets/redact';
import type { OutputListener } from './transport';

/*
 * The output of a running server command, shown to the owner while it arrives (HostCommand.ts has
 * the message and what a client does with it). One LiveOutput per attached run: the connector's
 * `onOutput` feeds `push`, which scrubs and sends each piece on the owner's socket, and `end` drops
 * the run's text once the log row is closed.
 *
 * Scrubbing is on the stream, with a held-back tail, not on line ends: each of stdout and stderr
 * goes through its own StreamRedactor (secrets/redact.ts), which keeps back the tail of what it has
 * seen that could still turn into a value, and sends everything before it scrubbed. A value split
 * across two reads is whole in the held text, so it is caught; and a command that prints without
 * line breaks is not held to its end, which a line-bound scrub would do. The two streams are never
 * mixed in one redactor, since a value split across stdout and stderr is not one the command wrote.
 * The tail is never sent live: when the command ends, the finished row (audit.ts) holds the whole,
 * scrubbed once over the complete text. A cut stream's tail is dropped there as well.
 *
 * The values are the ones the user held when the run began (loaded once); a value saved later is
 * scrubbed from the GET and the finished row, not from pieces already sent.
 *
 * The text so far is kept in memory while the run lasts, so a client that opens the log mid-run
 * reads it over GET (audit.ts findCommand) and a missed piece costs a re-read, never a wrong view.
 * Memory: the text of one run, at most about twice the connector's per-stream cap, until `end`.
 */

// A NUL cannot be stored in a Postgres text column, and the finished row shows U+FFFD in its place
const withoutNul = (text: string): string => text.replaceAll('\u0000', '�');

interface RunningText {
  userId: number;
  text: string;
}

const running = new Map<number, RunningText>();

export interface LiveOutput {
  push: OutputListener;
  end: () => void;
}

/*
 * Starts the live output of command `commandId`, owned by `userId`. O(1) time; the redactor is the
 * caller's, loaded for this user just before the run.
 */
export const startLiveOutput = (
  userId: number,
  commandId: number,
  redactor: Redactor,
): LiveOutput => {
  const state: RunningText = { userId, text: '' };
  running.set(commandId, state);
  const streams = { stdout: redactor.stream(), stderr: redactor.stream() };
  return {
    // O(piece) time and memory, plus the redactor's scan of the held tail and the piece
    push: (stream, text) => {
      const safe = withoutNul(streams[stream].push(text));
      if (safe === '') return;
      const chunk: HostCommandOutputChunk = {
        id: commandId,
        offset: state.text.length,
        text: safe,
      };
      state.text += safe;
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'hostCommandOutput', row: chunk });
    },
    end: () => {
      running.delete(commandId);
    },
  };
};

/*
 * The scrubbed output so far of the user's command that is running, or null when it is not running
 * here (it has ended, never streamed, or is another user's).
 */
export const liveOutputOf = (userId: number, commandId: number): string | null => {
  const state = running.get(commandId);
  return state !== undefined && state.userId === userId ? state.text : null;
};
