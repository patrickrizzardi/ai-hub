import type { ReactionTargetKind } from '../../../../shared/validation/Reaction';

const subjectOf: Record<ReactionTargetKind, string> = {
  message: 'your message',
  image: 'the image you shared',
  file: 'the file you shared',
};

export const reactionAddedText = (emoji: string, kind: ReactionTargetKind, quote: string): string =>
  `The owner reacted ${emoji} to ${subjectOf[kind]}: ‘${quote}’`;

export const reactionRemovedText = (
  emoji: string,
  kind: ReactionTargetKind,
  quote: string,
): string => `The owner removed their ${emoji} reaction from ${subjectOf[kind]}: ‘${quote}’`;
