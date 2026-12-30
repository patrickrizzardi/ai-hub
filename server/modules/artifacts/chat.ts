import Artifact from '../../database/models/Artifact';
import Session from '../../database/models/Session';
import type { ArtifactChatView } from '../../../shared/validation/Artifact';
import { checkArtifactId, noSuchArtifact } from './errors';
import { findOwned } from '../findOwned';

export interface ArtifactChat extends ArtifactChatView {
  members: ReadonlyArray<string>;
  agentId: number | null;
}

type ChatStart = Pick<Artifact, 'userId' | 'chatSessionId' | 'createdBySessionId'>;

export const chatOf = async (artifact: ChatStart): Promise<ArtifactChat> => {
  const members: Array<string> = [];
  let next = artifact.chatSessionId ?? artifact.createdBySessionId;
  let newest: Session | null = null;
  while (next !== null && !members.includes(next)) {
    const row = await Session.findOne({
      where: { id: next, userId: artifact.userId },
      attributes: ['id', 'agentId', 'retired', 'replacedBySessionId'],
    });
    if (row === null) break;
    members.push(row.id);
    newest = row;
    next = row.replacedBySessionId;
  }
  return {
    sessionId: newest?.id ?? null,
    ended: newest === null || newest.retired,
    members,
    agentId: newest?.agentId ?? null,
  };
};

export const chatOfArtifact = async (
  userId: number,
  artifactId: string,
): Promise<{ artifact: Artifact; chat: ArtifactChat }> => {
  checkArtifactId(artifactId);
  const artifact = await findOwned(Artifact, { id: artifactId, userId }, noSuchArtifact);
  return { artifact, chat: await chatOf(artifact) };
};
