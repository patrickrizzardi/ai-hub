import type { ChangeTargetKind, LessonView } from '@shared/validation/Lesson';

interface Named {
  readonly id: number;
  readonly name: string;
}

/** The target kind as the Lessons page words it: a planning question, every other by its lowercase word. */
export const targetWord = (kind: ChangeTargetKind): string =>
  kind === 'planQuestion' ? 'planning question' : kind;

const agentNamed = (agents: ReadonlyArray<Named> | undefined, id: number | null): string | null =>
  id === null ? null : (agents?.find((agent) => agent.id === id)?.name ?? null);

/** Who wrote the lesson: the agent's name, or "a deleted agent". */
export const lessonWriter = (
  lesson: LessonView,
  agents: ReadonlyArray<Named> | undefined,
): string => agentNamed(agents, lesson.writtenByAgentId) ?? 'a deleted agent';

/** Who reviewed it: "you" for the owner, else the reviewing agent's name. */
export const lessonReviewer = (
  lesson: LessonView,
  agents: ReadonlyArray<Named> | undefined,
): string =>
  lesson.reviewedByKind === 'owner'
    ? 'you'
    : (agentNamed(agents, lesson.reviewedByAgentId) ?? 'a deleted agent');

/** "1 lesson", "3 lessons". */
export const lessonsWord = (n: number): string => `${n} lesson${n === 1 ? '' : 's'}`;

/**
 * How many of a plan's lessons need the owner, said after "N lessons": "none need you", "needs
 * you" (the one lesson there is), "1 needs you", "2 need you".
 */
export const needsWord = (needs: number, total: number): string => {
  if (needs === 0) {
    return 'none need you';
  }
  if (needs === 1) {
    return total === 1 ? 'needs you' : '1 needs you';
  }
  return `${needs} need you`;
};

/** The reason an archived lesson or suggestion was archived, in the one form the page shows it: "Archived: why". */
export const archivedReason = (reason: string): string => `Archived: ${reason}`;
