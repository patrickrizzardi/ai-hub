import type { Transaction } from 'sequelize';
import Session from '../../database/models/Session';
import { sequelize } from '../../database/models';
import type { SessionCreationAttributes } from '../../../shared/validation/Session';
import { cutCodePoints } from '../cutCodePoints';
import { heldByPausedParent } from './pause';
import type { InheritedHold } from './pause';

/*
 * Writes a new session's row as its first message is dispatched (dispatch.ts startSession): created,
 * or, for a session a hand-off already wrote with its transfers (handOff.ts), updated with what the
 * agent is served now (its first prompt is built from the library as it stands, so that is what it
 * has been told), which is all the rest of the row that dispatch works out. A new row's pause is
 * decided from the parent's row, read under a row lock in the same transaction as the insert, so a
 * pause of the parent writes before the child is read for the cascade or after it is created paused
 * (pause.ts). Answers the holds the row was written with (the owner's, the agent's with its root and
 * agent, a Stop's mark), null when it is not paused. O(1) time and memory.
 */
export const storeNewSession = async (
  row: Omit<
    SessionCreationAttributes,
    'paused' | 'pausedBy' | 'ownerHold' | 'agentHold' | 'pausedByAgentId' | 'holdStopped'
  > &
    Required<
      Pick<SessionCreationAttributes, 'lineContext' | 'grantedHubTools' | 'deliveredLibrary'>
    > & { id: string; userId: number },
  adopted: boolean,
  // runs in the insert's transaction once the row exists, for what must not outlive a refusal of
  // its own (the attachments a dispatch passes: images/pass.ts); a throw leaves no session behind
  within?: (transaction: Transaction) => Promise<void>,
): Promise<InheritedHold | null> => {
  if (!adopted) {
    return sequelize.transaction(async (transaction) => {
      const inherited =
        row.parentSessionId === null || row.parentSessionId === undefined
          ? null
          : await heldByPausedParent(row.userId, row.parentSessionId, transaction);
      await Session.create(
        {
          ...row,
          paused: inherited !== null,
          pausedBy: inherited?.root ?? null,
          ownerHold: inherited?.flags.owner ?? false,
          agentHold: inherited?.flags.agent ?? false,
          pausedByAgentId: inherited?.agentId ?? null,
          holdStopped: inherited?.stopped ?? false,
        },
        { transaction },
      );
      await within?.(transaction);
      return inherited;
    });
  }
  const { lineContext, grantedHubTools, deliveredLibrary, id } = row;
  await Session.update(
    { lineContext, grantedHubTools, deliveredLibrary },
    { where: { id }, silent: true },
  );
  return null;
};

export const TITLE_LENGTH = 80;

// A session's title, made from the message that starts it: whitespace collapsed to single spaces,
// cut to TITLE_LENGTH characters (whole code points, so no character is split in half).
export const sessionTitle = (text: string): string =>
  cutCodePoints(text.replaceAll(/\s+/g, ' ').trim(), TITLE_LENGTH).text.trimEnd();
