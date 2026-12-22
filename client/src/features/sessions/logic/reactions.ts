import type { ReactionTargetKind, ReactionView } from '@shared/validation/Reaction';

export const targetKeyOf = (kind: ReactionTargetKind, id: string): string => `${kind}:${id}`;

const isActive = (reaction: ReactionView): boolean => reaction.removedAt === null;

export const activeByTarget = (
  reactions: ReadonlyArray<ReactionView>,
): ReadonlyMap<string, ReadonlyArray<ReactionView>> => {
  const grouped = new Map<string, Array<ReactionView>>();
  for (const reaction of reactions) {
    if (!isActive(reaction)) {
      continue;
    }
    const key = targetKeyOf(reaction.targetKind, reaction.targetId);
    grouped.set(key, [...(grouped.get(key) ?? []), reaction]);
  }
  return grouped;
};

const progressOf = (reaction: ReactionView): number => {
  if (reaction.removedAt !== null) {
    return 2;
  }
  return reaction.deliveredAt === null ? 0 : 1;
};

export const mergeReaction = (
  held: ReadonlyArray<ReactionView>,
  incoming: ReactionView,
): ReadonlyArray<ReactionView> => {
  const old = held.find((reaction) => reaction.id === incoming.id);
  if (old === undefined) {
    return [...held, incoming];
  }
  if (progressOf(incoming) < progressOf(old)) {
    return held;
  }
  return held.map((reaction) => (reaction.id === incoming.id ? incoming : reaction));
};

export type ChipState = 'delivered' | 'queued' | 'failed';

export const chipStateOf = (reaction: ReactionView): ChipState => {
  if (reaction.state === 'failed') {
    return 'failed';
  }
  return reaction.deliveredAt === null ? 'queued' : 'delivered';
};

const HEADING_LINE = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const LABEL_WORDS = 8;

export const labelOfText = (text: string): string => {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const heading = lines
    .map((line) => HEADING_LINE.exec(line)?.[1])
    .find((found) => found !== undefined);
  if (heading !== undefined) {
    return heading;
  }
  const words = text
    .replace(/[#*_`>~[\]()-]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word !== '');
  const head = words.slice(0, LABEL_WORDS).join(' ');
  return words.length > LABEL_WORDS ? `${head}…` : head;
};

export interface ReactionNote {
  readonly reactionId: string;
  readonly emoji: string;
  readonly removal: boolean;
  readonly targetKey: string;
  readonly label: string;
}

export const noteWords = (note: Pick<ReactionNote, 'emoji' | 'removal' | 'label'>): string =>
  note.removal ? `Removed ${note.emoji} from ‘${note.label}’` : `${note.emoji} on ‘${note.label}’`;

const FAILURE_FALLBACK = 'The reaction did not reach the agent.';

export const failureOf = (reaction: ReactionView): string => reaction.failure ?? FAILURE_FALLBACK;

export const clockOf = (iso: string): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    return '';
  }
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

export const chipTip = (reaction: ReactionView, agent: string, retired: boolean): string => {
  const state = chipStateOf(reaction);
  const reacted = `You reacted ${reaction.emoji}`;
  if (retired) {
    return `${reacted}. This session is retired.`;
  }
  if (state === 'failed') {
    return `${reacted} · not delivered. Click to remove. ${agent} is not told.`;
  }
  if (state === 'queued') {
    return `${reacted} · queued. Click to remove. ${agent} is told.`;
  }
  const at = reaction.deliveredAt === null ? '' : clockOf(reaction.deliveredAt);
  return `${reacted} · delivered ${at}. Click to remove. ${agent} is told.`;
};
