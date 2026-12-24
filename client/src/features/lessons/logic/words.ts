import type { ChangeTargetKind, LessonView } from '@shared/validation/Lesson';

interface Named {
  readonly id: number;
  readonly name: string;
}

const targetWord = (kind: ChangeTargetKind): string =>
  kind === 'planQuestion' ? 'planning question' : kind;

export const targetLabel = (kind: ChangeTargetKind): string => {
  const word = targetWord(kind);
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
};

export const lessonWriter = (
  lesson: LessonView,
  agents: ReadonlyArray<Named> | undefined,
): string =>
  lesson.writtenByAgentId === null
    ? 'a deleted agent'
    : (agents?.find((agent) => agent.id === lesson.writtenByAgentId)?.name ?? 'a deleted agent');

export const lessonsWord = (count: number): string => `${count} lesson${count === 1 ? '' : 's'}`;

export const cardsWord = (count: number): string => `${count} card${count === 1 ? '' : 's'}`;

export const daysWord = (days: number): string => `${days} day${days === 1 ? '' : 's'}`;

export const archivedReason = (reason: string): string => `Archived: ${reason}`;

export const agoWords = (iso: string, nowMs: number): string => {
  const minutes = Math.floor((nowMs - Date.parse(iso)) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${daysWord(Math.floor(hours / 24))} ago`;
};
