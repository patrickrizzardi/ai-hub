import { Op } from 'sequelize';
import Note from '../../database/models/Note';
import { measureTokens } from '../claude/tokenMeter';
import { attempt } from './errors';
import type { NoteResult } from './errors';
import { publishNotes, viewsOfNotes } from './notes';
import { renderPromptNoteFull, renderPromptNoteHeader } from './promptText';

/*
 * The token counts of notes, measured the way a rule's are (library/tokenCounts.ts, which calls
 * these from its pass, so the count worker (library/countWorker.ts) keeps notes filled in with no
 * writer having to ask). headerTokens is the count of the note's header as it is sent up front
 * (title and readWhen, escaped as sent: promptText.ts renderPromptNoteHeader) and contentTokens of the note in full as sent (renderPromptNoteFull: title
 * and body). A count is null until measured, and the database nulls it again when
 * the text it was measured on changes (migration 97). A count is written only where the text is
 * still the text that was measured, so a slow measurement of old text never lands on an edited
 * note. A count that lands is pushed to the owner with the fresh row, once however many landed.
 */

export const findUnmeasuredNoteIds = async (): Promise<NoteResult<Array<number>>> =>
  attempt(async () =>
    (
      await Note.findAll({
        attributes: ['id'],
        where: { [Op.or]: [{ headerTokens: null }, { contentTokens: null }] },
      })
    ).map((row) => row.id),
  );

/*
 * Stores the counts measured on this text of a note (a null count is left as it is) and pushes the
 * fresh row to the owner once. A count lands only where the note still has the text it was measured
 * on, so a measurement of old text never stores on an edited note. Answers true when a count
 * landed. A failed push does not fail the store: the counts are stored. Throws a database failure;
 * the exported storeNoteCounts and measureNote answer it as a result.
 */
const landCounts = async (
  measuredOn: { id: number; title: string; readWhen: string; body: string },
  counts: { headerTokens: number | null; contentTokens: number | null },
): Promise<boolean> => {
  const { id, title, readWhen, body } = measuredOn;
  const [headerStored, contentStored] = await Promise.all([
    counts.headerTokens === null
      ? false
      : Note.update(
          { headerTokens: counts.headerTokens },
          {
            where: { id, title, readWhen },
            // a count is bookkeeping, not an edit: updatedAt stays put
            silent: true,
          },
        ).then(([count]) => count === 1),
    counts.contentTokens === null
      ? false
      : Note.update(
          { contentTokens: counts.contentTokens },
          { where: { id, title, body }, silent: true },
        ).then(([count]) => count === 1),
  ]);
  if (!headerStored && !contentStored) return false;
  try {
    const fresh = await Note.findByPk(id);
    if (fresh !== null) publishNotes(await viewsOfNotes([fresh]));
  } catch (error) {
    console.error(`Pushing note ${id} after its count landed failed`, error);
  }
  return true;
};

// landCounts for a caller outside the module: a database failure is a 'failed' result, never a throw.
export const storeNoteCounts = async (
  measuredOn: { id: number; title: string; readWhen: string; body: string },
  counts: { headerTokens: number | null; contentTokens: number | null },
): Promise<NoteResult<boolean>> => attempt(async () => landCounts(measuredOn, counts));

/*
 * Measures whichever of the note's two counts is null and stores them. A note that no longer
 * exists, or whose counts are both present, is left alone. Answers true when a count landed. The
 * measurement boots a throwaway session (seconds); when it fails the counts stay null and the
 * refusal is a 'failed' one, so the caller can rest the note and try again.
 */
export const measureNote = async (id: number): Promise<NoteResult<boolean>> =>
  attempt(async () => {
    const note = await Note.findByPk(id);
    if (note === null) return false;
    const needHeader = note.headerTokens === null;
    const needContent = note.contentTokens === null;
    if (!needHeader && !needContent) return false;

    const [header = 0, content = 0] = await measureTokens(
      [
        needHeader ? renderPromptNoteHeader(note) : '',
        needContent ? renderPromptNoteFull(note) : '',
      ],
      note.userId,
    );
    return landCounts(note, {
      headerTokens: needHeader ? header : null,
      contentTokens: needContent ? content : null,
    });
  });
