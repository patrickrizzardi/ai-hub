import type { LessonView } from '@shared/validation/Lesson';
import { createContext, useContext } from 'react';

import type { Agent } from '../../library/api/types';
import type { LessonShow } from '../logic/ledger';

export interface LessonsActions {
  readonly show: LessonShow;
  readonly nowMs: number;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projectName: (projectId: number) => string;
  readonly selected: ReadonlySet<number>;
  readonly making: ReadonlySet<number>;
  readonly rejecting: number | null;
  readonly asking: ReadonlySet<number>;
  readonly askFailures: ReadonlyMap<number, string>;
  readonly selectLessons: (ids: ReadonlyArray<number>, on: boolean) => void;
  readonly makeCards: (lessons: ReadonlyArray<LessonView>) => void;
  readonly openReject: (lessonId: number) => void;
  readonly closeReject: () => void;
  readonly rejectLessons: (lessons: ReadonlyArray<LessonView>, reason: string) => void;
  readonly reopenLesson: (lesson: LessonView) => void;
  readonly showAllLessons: () => void;
  readonly askPlans: (planIds: ReadonlyArray<number>) => void;
  readonly skipPlans: (planIds: ReadonlyArray<number>) => void;
}

const LessonsActionsContext = createContext<LessonsActions | null>(null);

export const LessonsActionsProvider = LessonsActionsContext.Provider;

export const useLessonsActions = (): LessonsActions => {
  const actions = useContext(LessonsActionsContext);
  if (actions === null) {
    throw new Error('useLessonsActions needs the Lessons view around it');
  }
  return actions;
};
