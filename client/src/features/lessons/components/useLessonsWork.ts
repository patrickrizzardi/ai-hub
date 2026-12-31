import { plural } from '@/lib/words';
import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import { useCallback, useMemo, useState } from 'react';

import { describeFailure } from '@/lib/failure';

import type { Decisions } from '../api/decisions';
import { toDecideOf } from '../logic/reviewsView';
import type { TrayState } from './CardTray';
import type { ToastMessage } from './Toast';

export interface LessonsWork {
  readonly selected: ReadonlySet<number>;
  readonly making: ReadonlySet<number>;
  readonly rejecting: number | null;
  readonly asking: ReadonlySet<number>;
  readonly askFailures: ReadonlyMap<number, string>;
  readonly tray: TrayState | null;
  readonly toast: ToastMessage | null;
  readonly selectLessons: (ids: ReadonlyArray<number>, on: boolean) => void;
  readonly clearSelection: () => void;
  readonly makeCards: (lessons: ReadonlyArray<LessonView>) => void;
  readonly retryTray: () => void;
  readonly dismissTray: () => void;
  readonly openReject: (lessonId: number) => void;
  readonly closeReject: () => void;
  readonly rejectLessons: (lessons: ReadonlyArray<LessonView>, reason: string) => void;
  readonly reopenLesson: (lesson: LessonView) => void;
  readonly askPlans: (planIds: ReadonlyArray<number>) => void;
  readonly skipPlans: (planIds: ReadonlyArray<number>) => void;
  readonly dismissToast: () => void;
}

const withIds = (
  held: ReadonlySet<number>,
  ids: ReadonlyArray<number>,
  on: boolean,
): Set<number> => {
  const next = new Set(held);
  for (const id of ids) {
    if (on) {
      next.add(id);
    } else {
      next.delete(id);
    }
  }
  return next;
};

const lessonsWordOf = (count: number): string => plural(count, 'lesson');

export const useLessonsWork = ({
  plans,
  decisions,
  projectName,
  onCardsMade,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
  readonly decisions: Decisions;
  readonly projectName: (projectId: number) => string;
  readonly onCardsMade: () => void;
}): LessonsWork => {
  const [pickedIds, setPickedIds] = useState<ReadonlySet<number>>(new Set());
  const [making, setMaking] = useState<ReadonlySet<number>>(new Set());
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [asking, setAsking] = useState<ReadonlySet<number>>(new Set());
  const [askFailures, setAskFailures] = useState<ReadonlyMap<number, string>>(new Map());
  const [tray, setTray] = useState<TrayState | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const toDecideById = useMemo(
    () => new Map(plans.flatMap((plan) => toDecideOf(plan)).map((lesson) => [lesson.id, lesson])),
    [plans],
  );
  const selected = useMemo(
    () => new Set([...pickedIds].filter((id) => toDecideById.has(id))),
    [pickedIds, toDecideById],
  );

  const showFailure = useCallback((error: unknown): void => {
    setToast({ text: describeFailure(error).message, undo: null });
  }, []);

  const selectLessons = useCallback((ids: ReadonlyArray<number>, on: boolean): void => {
    setPickedIds((held) => withIds(held, ids, on));
  }, []);

  const makeCards = useCallback(
    (lessons: ReadonlyArray<LessonView>): void => {
      const ids = lessons.map((lesson) => lesson.id);
      setMaking(new Set(ids));
      decisions
        .makeCards(lessons)
        .then((outcome) => {
          setTray((held) => ({
            cards: [
              ...(held?.cards ?? []),
              ...outcome.made.map((made) => ({
                cardId: made.cardId,
                project: projectName(made.projectId),
              })),
            ],
            failures: outcome.failed.map((failure) => ({
              lessonId: failure.lessonId,
              reason: failure.reason,
            })),
            lastTried: lessons.length,
          }));
          setPickedIds((held) => withIds(held, ids, false));
          onCardsMade();
        })
        .catch(showFailure)
        .finally(() => setMaking(new Set()));
    },
    [decisions, projectName, onCardsMade, showFailure],
  );

  const retryTray = useCallback((): void => {
    const lessons = (tray?.failures ?? [])
      .map((failure) => toDecideById.get(failure.lessonId))
      .filter((lesson) => lesson !== undefined);
    if (lessons.length === 0) {
      setTray((held) => (held === null ? null : { ...held, failures: [] }));
      return;
    }
    makeCards(lessons);
  }, [tray, toDecideById, makeCards]);

  const undoReject = useCallback(
    (decided: ReadonlyArray<LessonView>): (() => void) =>
      (): void => {
        decisions.reopen(decided).catch(showFailure);
      },
    [decisions, showFailure],
  );

  const rejectLessons = useCallback(
    (lessons: ReadonlyArray<LessonView>, reason: string): void => {
      setRejecting(null);
      decisions
        .reject(lessons, reason)
        .then((outcome) => {
          setPickedIds((held) =>
            withIds(
              held,
              outcome.decided.map((lesson) => lesson.id),
              false,
            ),
          );
          const failedWords =
            outcome.failed.length === 0
              ? ''
              : ` ${outcome.failed.length} failed: ${outcome.failed[0]?.reason ?? ''}`;
          setToast({
            text: `${lessonsWordOf(outcome.decided.length)} rejected.${failedWords}`,
            undo: outcome.decided.length === 0 ? null : undoReject(outcome.decided),
          });
        })
        .catch(showFailure);
    },
    [decisions, showFailure, undoReject],
  );

  const reopenLesson = useCallback(
    (lesson: LessonView): void => {
      decisions
        .reopen([lesson])
        .then((outcome) => {
          if (outcome.failed.length > 0) {
            setToast({ text: outcome.failed[0]?.reason ?? 'Could not reopen it.', undo: null });
          }
        })
        .catch(showFailure);
    },
    [decisions, showFailure],
  );

  const runPlans = useCallback(
    (
      planIds: ReadonlyArray<number>,
      send: (ids: ReadonlyArray<number>) => ReturnType<Decisions['ask']>,
      then: (changed: ReadonlyArray<LessonReviewPlan>) => void,
    ): void => {
      setAsking((held) => withIds(held, planIds, true));
      setAskFailures((held) => {
        const next = new Map(held);
        for (const id of planIds) {
          next.delete(id);
        }
        return next;
      });
      send(planIds)
        .then((outcome) => {
          setAskFailures((held) => {
            const next = new Map(held);
            for (const failure of outcome.failed) {
              next.set(failure.planId, failure.reason);
            }
            return next;
          });
          then(outcome.changed);
        })
        .catch(showFailure)
        .finally(() => setAsking((held) => withIds(held, planIds, false)));
    },
    [showFailure],
  );

  const askPlans = useCallback(
    (planIds: ReadonlyArray<number>): void => runPlans(planIds, decisions.ask, () => undefined),
    [runPlans, decisions.ask],
  );

  const skipPlans = useCallback(
    (planIds: ReadonlyArray<number>): void =>
      runPlans(planIds, decisions.skip, (changed) => {
        if (changed.length === 0) {
          return;
        }
        const skippedIds = changed.map((plan) => plan.plan.id);
        setToast({
          text:
            changed.length === 1
              ? `Review of plan #${skippedIds[0]} skipped.`
              : `${changed.length} reviews skipped.`,
          undo: () => {
            decisions.unskip(skippedIds).catch(showFailure);
          },
        });
      }),
    [runPlans, decisions, showFailure],
  );

  return {
    selected,
    making,
    rejecting,
    asking,
    askFailures,
    tray,
    toast,
    selectLessons,
    clearSelection: () => setPickedIds(new Set()),
    makeCards,
    retryTray,
    dismissTray: () => setTray(null),
    openReject: setRejecting,
    closeReject: () => setRejecting(null),
    rejectLessons,
    reopenLesson,
    askPlans,
    skipPlans,
    dismissToast: () => setToast(null),
  };
};
