import type { ReactElement } from 'react';

import type { Sendable } from '../logic/upload';
import type { SessionActions } from '../useSessionActions';
import { sendFromBox } from './sendFromBox';
import { StuckNoteChip } from './StuckNoteChip';
import { clearStuckNote, useStuckNote } from './stuckNotes';

export interface StuckComposer {
  readonly slot: (attachmentChips: ReactElement | null) => ReactElement | null;
  readonly active: boolean;
  readonly hasSomethingToSend: (sendableCount: number) => boolean;
  readonly clear: () => void;
  readonly send: (
    actions: Pick<SessionActions, 'send' | 'sendStuck'>,
    text: string,
    attached: Sendable | undefined,
  ) => boolean;
}

export const useStuckComposer = (sessionId: string): StuckComposer => {
  const note = useStuckNote(sessionId);
  const clear = (): void => clearStuckNote(sessionId);
  return {
    slot: (attachmentChips) => {
      if (note === undefined) {
        return attachmentChips;
      }
      return (
        <>
          <StuckNoteChip note={note} onClear={clear} />
          {attachmentChips}
        </>
      );
    },
    active: note !== undefined,
    hasSomethingToSend: (sendableCount) => sendableCount > 0 || note !== undefined,
    clear,
    send: (actions, text, attached) => sendFromBox(actions, sessionId, text, attached),
  };
};
