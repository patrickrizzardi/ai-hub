import { HubToolError } from '../claude';

const holding = new Set<string>();

export const holdQuestions = (sessionId: string): void => {
  holding.add(sessionId);
};

export const releaseQuestions = (sessionId: string): void => {
  holding.delete(sessionId);
};

export const refuseWhileHeld = (sessionId: string): void => {
  if (holding.has(sessionId)) {
    throw new HubToolError(
      'you filled discussFirst earlier and the owner has not replied yet, so no question can be asked. End your turn and wait for the owner’s next message; questions open again then.',
    );
  }
};
