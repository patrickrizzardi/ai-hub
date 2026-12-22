import type { startTurn } from '../modules/claude/execute';

export const storeConversationMarker = async (sessionId: string): Promise<void> => {
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  await SessionMessage.create({
    sessionId,
    subpath: '',
    uuid: null,
    type: 'custom-title',
    payload: { type: 'custom-title', customTitle: 'stub', sessionId },
    fromSessionId: null,
  });
};

export const storingTranscript =
  (runner: typeof startTurn): typeof startTurn =>
  (prompt, session, ...rest) => {
    const turn = runner(prompt, session, ...rest);
    if (session.resume === true) return turn;
    const stored = storeConversationMarker(session.id);
    return { ...turn, done: Promise.all([stored, turn.done]).then(([, result]) => result) };
  };
