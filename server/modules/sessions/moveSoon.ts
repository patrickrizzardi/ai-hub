import { worktreeMoveMessage } from './hubMessage';
import { runningTurn } from './turns';

export type MoveSession = (text: string) => void;

export const moveSoonOf =
  (sessionId: string, moveSession: MoveSession) =>
  (text: string): void => {
    const calling = runningTurn(sessionId);
    if (calling === undefined) return;
    setTimeout(() => {
      if (runningTurn(sessionId) === calling) {
        moveSession(worktreeMoveMessage(text));
        return;
      }
      calling.done.then(
        (result) => {
          if (!result.cancelled) moveSession(worktreeMoveMessage(text));
        },
        () => undefined,
      );
    }, 0);
  };
