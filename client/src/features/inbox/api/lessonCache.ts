import type { QueryClient } from '@tanstack/react-query';
import type { LessonView } from '@shared/validation/Lesson';

import { inBackground } from '@/lib/background';
import { applyVersioned } from '@/lib/liveCache';

import { layLesson } from '../../lessons/api/cache';
import { inboxKeys } from './cache';

/*
 * The lessons' cache: the open list (approved, waiting on the owner), the decided list (dismissed
 * by the owner) and a map of every lesson seen, which keeps one open on screen after it leaves
 * both lists. Every write (a push, the owner's own answer, a 409's `current`) goes through
 * `applyLesson`, under the shared version rule: a row older than the one held changes nothing. It
 * also lays the lesson over the Lessons page's list of every lesson (features/lessons/api/cache.ts).
 */

/** Whether a lesson waits on the owner. */
export const isOpenLesson = (lesson: LessonView): boolean => lesson.status === 'approved';

/** Whether the owner dismissed it: archived by the owner, not by an agent that led its writer. */
export const isDismissedLesson = (lesson: LessonView): boolean =>
  lesson.status === 'archived' && lesson.reviewedByKind === 'owner';

/** The order the server lists in: newest first, the later id first among equal times. */
const newestFirst = (a: LessonView, b: LessonView): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id;

const lay = (
  client: QueryClient,
  key: typeof inboxKeys.lessonsOpen | typeof inboxKeys.lessonsDecided,
  lesson: LessonView,
  keep: boolean,
): void => {
  client.setQueryData<Array<LessonView>>(key, (list) => {
    if (list === undefined) {
      return undefined;
    }
    const next = applyVersioned(list, lesson, keep);
    return next === null ? list : next.sort(newestFirst);
  });
  // a read still out was built before this write and would put the older list back over it
  if (client.isFetching({ queryKey: key }) > 0) {
    inBackground(client.invalidateQueries({ queryKey: key }));
  }
};

/**
 * A lesson written by anyone laid over both lists: it is in the open list while approved, in the
 * decided list once the owner archived it, and in neither otherwise.
 */
export const applyLesson = (client: QueryClient, lesson: LessonView): void => {
  layLesson(client, lesson);
  const seen = client.getQueryData<Record<number, LessonView>>(inboxKeys.lessonsSeen) ?? {};
  // the newest version known anywhere: the seen map, or either list a read filled
  const known = [
    seen[lesson.id],
    ...(client.getQueryData<Array<LessonView>>(inboxKeys.lessonsOpen) ?? []),
    ...(client.getQueryData<Array<LessonView>>(inboxKeys.lessonsDecided) ?? []),
  ].filter((one) => one?.id === lesson.id);
  const held = known.reduce<LessonView | undefined>(
    (top, one) =>
      one !== undefined && (top === undefined || one.version > top.version) ? one : top,
    undefined,
  );
  if (held !== undefined && held.version > lesson.version) {
    return;
  }
  client.setQueryData<Record<number, LessonView>>(inboxKeys.lessonsSeen, {
    ...seen,
    [lesson.id]: lesson,
  });
  lay(client, inboxKeys.lessonsOpen, lesson, isOpenLesson(lesson));
  lay(client, inboxKeys.lessonsDecided, lesson, isDismissedLesson(lesson));
};
