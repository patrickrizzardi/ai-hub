import { handoffText, originalBriefText, PREDECESSOR_HANDOFF_HEADER } from './replacementHandoff';
import type { Handoff } from './replacementHandoff';

export interface FirstMessageParts {
  originalBrief: string | null;
  conversation: string;
  handoff: Handoff;
  movedNotes: Array<string>;
  carriedAttachments: string | null;
}

export const afterNoteText = ({
  originalBrief,
  conversation,
  handoff,
  movedNotes,
  carriedAttachments,
}: FirstMessageParts): string =>
  [
    originalBriefText(originalBrief),
    conversation,
    handoffText(handoff, PREDECESSOR_HANDOFF_HEADER),
    ...movedNotes,
    ...(carriedAttachments === null ? [] : [carriedAttachments]),
  ].join('\n\n');

export const firstMessageText = (worktreeNote: string | null, afterNote: string): string =>
  worktreeNote === null ? afterNote : `${worktreeNote}\n\n${afterNote}`;
