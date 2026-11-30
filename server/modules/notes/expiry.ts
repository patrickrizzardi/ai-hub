import { Op, literal } from 'sequelize';
import Note from '../../database/models/Note';
import { attempt, succeed } from './errors';
import type { NoteResult } from './errors';
import { EXPIRED_REASON, publishNotes, viewsOfNotes } from './notes';

/*
 * The expiry pass: archives every live note whose `expiresAt` has passed, so the owner's list shows
 * it as archived (and restorable) rather than live. It is housekeeping only. A note past its date
 * is already out of every agent's audience at the moment it passes (audience.ts), so a late or
 * missed pass never lets an expired note reach a session.
 *
 * One timer chain in the hub process (startNoteExpirySweep, started from main.ts): a pass at start
 * and then every ten minutes, never two at once; a test drives one pass with
 * archiveExpiredNotes(now). A pass that fails is logged and the chain goes on. Each archived note
 * is pushed to its owner as a 'rowUpdated' message.
 */

const SWEEP_INTERVAL_MS = 10 * 60_000;

/*
 * Archives the live notes expiring at or before `now` in one statement and returns how many. A
 * note with no expiry, or one after `now`, or one already archived, is not touched. O(k + log n)
 * with the partial index on expiresAt, k the notes archived.
 */
export const archiveExpiredNotes = async (
  now: Date = new Date(),
): Promise<NoteResult<{ archived: number }>> => {
  const archived = await attempt(async () => {
    const [, rows] = await Note.update(
      {
        archivedAt: now,
        archivedByKind: 'hub',
        archivedByAgentId: null,
        archiveReason: EXPIRED_REASON,
        version: literal('"version" + 1'),
      },
      { where: { archivedAt: null, expiresAt: { [Op.lte]: now } }, returning: true },
    );
    return rows;
  });
  if (!archived.ok) return archived;
  // the notes are archived: a failed push must not report the pass as failed
  try {
    publishNotes(await viewsOfNotes(archived.value));
  } catch (error) {
    console.error('Pushing the notes the expiry pass archived failed', error);
  }
  return succeed({ archived: archived.value.length });
};

// Starts the sweep and returns a function that stops it.
export const startNoteExpirySweep = (): (() => void) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pass = async (): Promise<void> => {
    const result = await archiveExpiredNotes();
    if (!result.ok) {
      console.error('The note expiry pass failed', result.error.cause ?? result.error);
    }
    if (!stopped) schedule(SWEEP_INTERVAL_MS);
  };
  const schedule = (delayMs: number): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), delayMs);
    timer.unref();
  };
  // the first pass runs at once, as the header says
  schedule(0);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
