import { NoteCleanupStartSchema } from '../../../shared/validation/NoteCleanup';
import type { NoteCleanupStarted } from '../../../shared/validation/NoteCleanup';
import { NOTES_CLEANUP_TASK, NOTES_CLEANUP_TITLE } from '../notes/cleanupTask';
import { abandonCleanup, reserveCleanup } from '../notes/cleanups';
import { parseInput, unwrapNote } from '../notes/errors';
import { dispatch, hubAttachOf } from './dispatch';

/*
 * The owner's start of a notes cleanup session (shared/validation/NoteCleanup.ts, notes/cleanups.ts).
 * One session per agent per project at a time. The cleanup row is written first, under the session
 * id minted here, so the session is served the proposal tool from its first turn
 * (libraryDelivery.ts sessionGranted). A second start while that cleanup is 'started' or 'open'
 * answers its session, and waits for the session to exist when the first start is still making it,
 * so the id it returns can always be opened (a second start that waited on a launch that failed
 * fails with it). A session that fails to start leaves no cleanup behind.
 * Kept apart from the tool's op (hubNoteCleanup.ts), which dispatch.ts's imports reach: this file
 * imports dispatch.
 */

const starting = new Map<string, Promise<void>>();

// The cleanup session of the agent in the project: the running one, else a new one.
export const startNotesCleanup = async (
  userId: number,
  input: unknown,
): Promise<NoteCleanupStarted> => {
  const { agentId, projectId } = unwrapNote(parseInput(NoteCleanupStartSchema, input));
  const sessionId = crypto.randomUUID();
  const { cleanup, created } = unwrapNote(
    await reserveCleanup(userId, agentId, projectId, sessionId),
  );
  if (!created) {
    await starting.get(cleanup.sessionId);
    return { sessionId: cleanup.sessionId, cleanupId: cleanup.id, alreadyRunning: true };
  }
  const launch = dispatch({
    userId,
    agentId,
    projectId,
    newSessionId: sessionId,
    title: NOTES_CLEANUP_TITLE,
    text: NOTES_CLEANUP_TASK,
    skipRelevance: true,
    attach: hubAttachOf,
  }).then(() => undefined);
  // a second start that finds this cleanup waits on the launch itself, so it fails with it
  starting.set(sessionId, launch);
  try {
    await launch;
  } catch (error) {
    unwrapNote(await abandonCleanup(cleanup));
    throw error;
  } finally {
    starting.delete(sessionId);
  }
  return { sessionId, cleanupId: cleanup.id, alreadyRunning: false };
};
