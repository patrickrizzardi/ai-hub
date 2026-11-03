import type { ChangeTargetKind, LessonView } from '@shared/validation/Lesson';

interface Named {
  readonly id: number;
  readonly name: string;
}

/** The target kind as the Inbox words it: a planning question, every other by its lowercase word. */
export const targetWord = (kind: ChangeTargetKind): string =>
  kind === 'planQuestion' ? 'planning question' : kind;

/** The row's third line: what kind of change, and which one. */
export const lessonTargetLine = (lesson: LessonView): string =>
  `${targetWord(lesson.changeTargetKind)} · ${lesson.changeTarget}`;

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
