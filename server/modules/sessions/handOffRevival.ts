import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import SessionMessage from '../../database/models/SessionMessage';
import { passableAttachmentsOf } from '../images';
import { LibraryError } from '../library';
import { carriedAttachmentsText } from './carriedAttachmentsText';
import { conversationText } from './handOffConversation';
import { afterNoteText, firstMessageText } from './handOffFirstMessage';
import { HandoffSchema } from './replacementHandoff';
import type { Handoff } from './replacementHandoff';
import { takenWorktreeNote } from './worktreeHandoff';
import { liveWalkthroughNotes } from './walkthroughs/handOffMove';

export class NoConversationError extends LibraryError {
  override readonly name = 'NoConversationError';

  constructor(sessionId: string) {
    super(
      `Session ${sessionId} has no stored conversation to resume, and it is not a hand-off successor, so it was not started as a blank conversation.`,
      'conflict',
    );
  }
}

const HAND_OFF_TOOL = 'mcp__hub__hand_off';

const hasStoredConversation = async (sessionId: string): Promise<boolean> =>
  (await SessionMessage.findOne({
    attributes: ['id'],
    where: { sessionId, subpath: '' },
  })) !== null;

const AssistantCalls = v.object({
  message: v.object({
    content: v.array(
      v.union([
        v.object({ type: v.literal('tool_use'), name: v.string(), input: v.unknown() }),
        v.looseObject({ type: v.string() }),
      ]),
    ),
  }),
});

const handoffCalledBy = async (predecessorId: string): Promise<Handoff | null> => {
  const rows = await sequelize.query<{ payload: unknown }>(
    `SELECT "payload" FROM "sessionMessages"
     WHERE "sessionId" = :predecessorId AND "subpath" = '' AND "type" = 'assistant'
       AND "payload"::jsonb -> 'message' -> 'content' @> :probe::jsonb
     ORDER BY "id" DESC`,
    {
      replacements: {
        predecessorId,
        probe: JSON.stringify([{ type: 'tool_use', name: HAND_OFF_TOOL }]),
      },
      type: QueryTypes.SELECT,
    },
  );
  for (const { payload } of rows) {
    const calls = v.safeParse(AssistantCalls, payload);
    if (!calls.success) continue;
    for (const call of calls.output.message.content.toReversed()) {
      if (call.type !== 'tool_use' || call.name !== HAND_OFF_TOOL) continue;
      const handoff = v.safeParse(HandoffSchema, call.input);
      if (handoff.success) return handoff.output;
    }
  }
  return null;
};

const refusedRebuild = (successorId: string, why: string): LibraryError =>
  new LibraryError(
    `Session ${successorId} is a hand-off successor with no stored conversation, and its first message could not be rebuilt (${why}), so it was not started as a blank conversation.`,
    'conflict',
  );

const rebuiltFirstMessage = async (userId: number, successor: Session): Promise<string | null> => {
  const predecessor = await Session.findOne({
    where: { userId, replacedBySessionId: successor.id },
  });
  if (predecessor === null) return null;
  const handoff = await handoffCalledBy(predecessor.id);
  if (handoff === null) {
    throw refusedRebuild(successor.id, `session ${predecessor.id} has no stored hand_off call`);
  }
  const conversation = await conversationText(userId, predecessor, {
    briefIsShown: predecessor.originalBrief !== null,
  });
  const afterNote = afterNoteText({
    originalBrief: predecessor.originalBrief,
    conversation,
    handoff,
    movedNotes: await liveWalkthroughNotes(userId, successor.id),
    carriedAttachments: carriedAttachmentsText(await passableAttachmentsOf(userId, predecessor.id)),
  });
  return firstMessageText(await takenWorktreeNote(userId, successor, predecessor.id), afterNote);
};

export const firstMessageToRevive = async (
  userId: number,
  session: Session,
): Promise<string | null> => {
  if (await hasStoredConversation(session.id)) return null;
  const rebuilt = await rebuiltFirstMessage(userId, session);
  if (rebuilt === null) throw new NoConversationError(session.id);
  return rebuilt;
};
