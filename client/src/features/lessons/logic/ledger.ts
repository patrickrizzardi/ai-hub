import type { AarItemKind } from '@shared/validation/Aar';
import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan, LessonReviewsView } from '@shared/validation/LessonReview';
import { reviewGroups } from '@shared/validation/LessonReview';

export type ProjectFilter = 'all' | number;

export type LessonShow = 'decide' | 'all';

export const projectFilterOf = (word: string | null): ProjectFilter => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : 'all';
};

export const inProject = (plan: LessonReviewPlan, filter: ProjectFilter): boolean =>
  filter === 'all' || plan.plan.projectId === filter;

export const viewInProject = (
  view: LessonReviewsView,
  filter: ProjectFilter,
): LessonReviewsView['groups'] => {
  const groups = { ...view.groups };
  for (const group of reviewGroups) {
    groups[group] = view.groups[group].filter((plan) => inProject(plan, filter));
  }
  return groups;
};

export const sectionTitles: Record<AarItemKind, string> = {
  cause: 'What went wrong, and why',
  sustain: 'Keep doing',
  improve: 'Do better next time',
  wentRight: 'What went right, and why',
};

const itemLetters: Record<AarItemKind, string> = {
  cause: 'C',
  sustain: 'K',
  improve: 'D',
  wentRight: 'R',
};

export const itemTag = (kind: AarItemKind, number: number): string =>
  `${itemLetters[kind]}${number}`;

export const quoteIsCause = (kind: AarItemKind): boolean => kind === 'cause';

export const chunked = <Item>(items: ReadonlyArray<Item>, size: number): Array<Array<Item>> => {
  const chunks: Array<Array<Item>> = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
};

export interface Landing {
  readonly project: string;
  readonly count: number;
}

export const landingOf = (projectNames: ReadonlyArray<string>): ReadonlyArray<Landing> => {
  const counts = new Map<string, number>();
  for (const project of projectNames) {
    counts.set(project, (counts.get(project) ?? 0) + 1);
  }
  return [...counts].map(([project, count]) => ({ project, count }));
};

export const visibleInPlan = (lesson: LessonView, show: LessonShow): boolean =>
  show === 'all' || lesson.toDecide;

export const wholeDaysSince = (iso: string, nowMs: number): number =>
  Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 86_400_000));

export const oldestStuckDays = (plans: ReadonlyArray<LessonReviewPlan>, nowMs: number): number =>
  Math.max(
    0,
    ...plans.map((plan) =>
      plan.plan.aarStartedAt === null ? 0 : wholeDaysSince(plan.plan.aarStartedAt, nowMs),
    ),
  );

export const toDecideCount = (plans: ReadonlyArray<LessonReviewPlan>): number =>
  plans.reduce((sum, plan) => sum + plan.counts.toDecide, 0);

export const checkStateOf = (selectedCount: number, total: number): boolean | 'indeterminate' => {
  if (total > 0 && selectedCount === total) {
    return true;
  }
  return selectedCount > 0 ? 'indeterminate' : false;
};
