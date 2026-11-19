import Session from '../../database/models/Session';
import type { SessionCreationAttributes } from '../../../shared/validation/Session';

/*
 * Writes a new session's row as its first message is dispatched (dispatch.ts startSession): created,
 * or, for a session a hand-off already wrote with its transfers (handOff.ts), updated with what the
 * agent is served now (its first prompt is built from the library as it stands, so that is what it
 * has been told), which is all the rest of the row that dispatch works out. O(1) time and memory.
 */
export const storeNewSession = async (
  row: SessionCreationAttributes &
    Required<
      Pick<SessionCreationAttributes, 'lineContext' | 'grantedHubTools' | 'deliveredLibrary'>
    > & { id: string },
  adopted: boolean,
): Promise<void> => {
  if (!adopted) {
    await Session.create(row);
    return;
  }
  const { lineContext, grantedHubTools, deliveredLibrary, id } = row;
  await Session.update(
    { lineContext, grantedHubTools, deliveredLibrary },
    { where: { id }, silent: true },
  );
};
