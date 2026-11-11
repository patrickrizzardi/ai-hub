import { Op } from 'sequelize';
import Note from '../../database/models/Note';
import { renderNoteFull } from '../../../shared/utils/noteText';
import { measureTokens } from '../claude/tokenMeter';
import { attempt } from './errors';
import type { NoteResult } from './errors';
import { publishNotes, viewsOfNotes } from './notes';
import { renderPromptNoteHeader } from './promptText';

/*
 * The token counts of notes, measured the way a rule's are (library/tokenCounts.ts, which calls
 * these from its pass, so the count worker (library/countWorker.ts) keeps notes filled in with no
 * writer having to ask). headerTokens is the count of the note's header as it is sent up front
 * (title and readWhen, escaped as sent: promptText.ts renderPromptNoteHeader) and contentTokens of the note in full (title
 * and body, renderNoteFull). A count is null until measured, and the database nulls it again when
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
      [needHeader ? renderPromptNoteHeader(note) : '', needContent ? renderNoteFull(note) : ''],
      note.userId,
    );
    const [headerStored, contentStored] = await Promise.all([
      needHeader
        ? Note.update(
            { headerTokens: header },
            {
              where: { id, title: note.title, readWhen: note.readWhen },
              // a count is bookkeeping, not an edit: updatedAt stays put
              silent: true,
            },
          ).then(([count]) => count === 1)
        : false,
      needContent
        ? Note.update(
            { contentTokens: content },
            { where: { id, title: note.title, body: note.body }, silent: true },
          ).then(([count]) => count === 1)
        : false,
    ]);
    if (!headerStored && !contentStored) return false;
    // the counts are stored: a failed push must not fail the measurement
    try {
      const fresh = await Note.findByPk(id);
      if (fresh !== null) publishNotes(await viewsOfNotes([fresh]));
    } catch (error) {
      console.error(`Pushing note ${id} after its count landed failed`, error);
    }
    return true;
  });
