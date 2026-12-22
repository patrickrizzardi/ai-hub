import type { ReactionView } from '@shared/validation/Reaction';

import { labelOfText, noteWords, targetKeyOf } from './reactions';
import type { ReactionNote } from './reactions';
import type { Entry } from './transcript';

const baseNameOf = (name: string): string => name.split('/').pop() ?? name;

const labelsOf = (entries: ReadonlyArray<Entry>): ReadonlyMap<string, string> => {
  const labels = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== 'agent') {
      continue;
    }
    for (const part of entry.parts) {
      if ((part.kind === 'interim' || part.kind === 'final') && part.id !== undefined) {
        labels.set(targetKeyOf('message', part.id), labelOfText(part.text));
      } else if (part.kind === 'images') {
        for (const image of part.images) {
          labels.set(targetKeyOf('image', image.id), baseNameOf(image.name));
        }
      } else if (part.kind === 'files') {
        for (const file of part.files) {
          labels.set(targetKeyOf('file', file.id), baseNameOf(file.name));
        }
      }
    }
  }
  return labels;
};

const noteOf = (
  reaction: ReactionView,
  removal: boolean,
  labels: ReadonlyMap<string, string>,
): ReactionNote => {
  const targetKey = targetKeyOf(reaction.targetKind, reaction.targetId);
  return {
    reactionId: reaction.id,
    emoji: reaction.emoji,
    removal,
    targetKey,
    label: labels.get(targetKey) ?? labelOfText(reaction.quote),
  };
};

export const withReactionNotes = (
  entries: ReadonlyArray<Entry>,
  reactions: ReadonlyArray<ReactionView>,
): Array<Entry> => {
  if (reactions.length === 0) {
    return [...entries];
  }
  const labels = labelsOf(entries);
  const handovers = new Map<string, { reaction: ReactionView; removal: boolean }>();
  for (const reaction of reactions) {
    if (reaction.messageId !== null) {
      handovers.set(reaction.messageId, { reaction, removal: false });
    }
    if (reaction.removalMessageId !== null) {
      handovers.set(reaction.removalMessageId, { reaction, removal: true });
    }
  }
  return entries.map((entry) => {
    const handover =
      entry.kind === 'user' && entry.id !== undefined ? handovers.get(entry.id) : undefined;
    if (entry.kind !== 'user' || handover === undefined) {
      return entry;
    }
    const reaction = noteOf(handover.reaction, handover.removal, labels);
    return { ...entry, text: noteWords(reaction), reaction, images: [], files: [] };
  });
};
