import Artifact from '../../database/models/Artifact';
import { ArtifactError, chatOfArtifact, withArtifactMarks } from '../artifacts';
import { dispatch } from './dispatch';
import type { Sent } from './dispatch';
import type { Emit } from './noting';

export type ArtifactSendRoute = { kind: 'continue'; sessionId: string } | { kind: 'started' };

const startingByArtifact = new Map<string, Promise<unknown>>();

const oneAtATime = async <T>(artifactId: string, work: () => Promise<T>): Promise<T> => {
  const before = startingByArtifact.get(artifactId) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(work);
  startingByArtifact.set(artifactId, mine);
  try {
    return await mine;
  } finally {
    if (startingByArtifact.get(artifactId) === mine) startingByArtifact.delete(artifactId);
  }
};

const primeText = (artifact: Artifact): string =>
  `[Artifact chat: Chief is chatting with you about the artifact "${artifact.title}" (id ${artifact.id}, latest version ${artifact.latestVersion}). The session that held this chat has ended, so you start it. Read the artifact with artifact_read before you answer.]`;

interface FreshStart {
  userId: number;
  artifact: Artifact;
  agentId: number;
  text: string;
  skipRelevance: boolean;
  onSent: Sent;
  attach: (sessionId: string) => Emit;
}

const startFresh = async ({
  userId,
  artifact,
  agentId,
  text,
  skipRelevance,
  onSent,
  attach,
}: FreshStart): Promise<void> => {
  const sessionId = crypto.randomUUID();
  const marked = await withArtifactMarks(
    userId,
    artifact.id,
    null,
    [primeText(artifact), text].filter((part) => part !== '').join('\n\n'),
  );
  const linking: { done: Promise<void> | null } = { done: null };
  try {
    await dispatch({
      userId,
      agentId,
      projectId: artifact.projectId,
      text: marked.text,
      title: artifact.title,
      nameWithHaiku: true,
      newSessionId: sessionId,
      skipRelevance,
      attach,
      onSent: (sent) => {
        linking.done = (async (): Promise<void> => {
          await marked.assignTo(sessionId);
          await Artifact.update(
            { chatSessionId: sessionId },
            { where: { id: artifact.id, userId }, silent: true },
          );
          onSent(sent);
        })();
      },
    });
    await linking.done;
  } catch (error) {
    await marked.giveBack();
    throw error;
  }
};

export const routeArtifactSend = async (input: {
  userId: number;
  artifactId: string;
  sessionId: string;
  text: string;
  hasUploads: boolean;
  skipRelevance: boolean;
  onSent: Sent;
  attach: (sessionId: string) => Emit;
}): Promise<ArtifactSendRoute> => {
  const { userId, artifactId, sessionId } = input;
  const first = await chatOfArtifact(userId, artifactId);
  if (!first.chat.members.includes(sessionId)) return { kind: 'continue', sessionId };
  if (!first.chat.ended && first.chat.sessionId !== null) {
    return { kind: 'continue', sessionId: first.chat.sessionId };
  }
  if (input.hasUploads) {
    throw new ArtifactError(
      "This artifact's chat has ended; images and files can only go to a session that has started",
      'invalid',
    );
  }
  return oneAtATime(artifactId, async () => {
    const { artifact, chat } = await chatOfArtifact(userId, artifactId);
    if (!chat.ended && chat.sessionId !== null) {
      return { kind: 'continue', sessionId: chat.sessionId };
    }
    const agentId = chat.agentId ?? artifact.createdByAgentId;
    if (agentId === null) {
      throw new ArtifactError(
        "This artifact's chat has ended and its agent no longer exists; pick a session to chat with",
        'invalid',
      );
    }
    await startFresh({ ...input, artifact, agentId });
    return { kind: 'started' };
  });
};
