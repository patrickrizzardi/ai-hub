import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';
import { LessonViewSchema } from '@shared/validation/Lesson';
import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';
import * as v from 'valibot';

import { useOpenCleanups } from '../../notes/api/cleanups';
import { libraryKeys } from '@/features/library/api/cache';
import { inBackground } from '@/lib/background';
import { conflictCard } from '@/lib/failure';

import { ApiError, useRequest } from '../../library/api/http';
import type { Answered } from '../logic/waiting';
import { inboxKeys, swapChange } from './cache';
import { applyLesson } from './lessonCache';
import { applyPushedTask, loadWaiting, recordDecision } from './waitingCache';

/* Every Inbox read and write. Paths follow server/transport/http/libraryChanges.ts. */

/** Every library change request, newest first; the page splits it into waiting and decided. */
export const useChanges = (): UseQueryResult<Array<LibraryChangeEntry>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.list,
    queryFn: async () => request('GET', '/library-changes?status=all'),
  });
};

/** One request whole: both texts, the item as it is now, and whether an approval would be refused. */
export const useChange = (id: number | null): UseQueryResult<LibraryChangeDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.detail(id ?? 0),
    queryFn: async () => request('GET', `/library-changes/${id}`),
    enabled: id !== null,
  });
};

/**
 * Which of the waiting requests an approval would refuse. The list entry cannot say (staleness is
 * worked out against the item as it is now), so each waiting request is read whole, under the
 * key the detail pane reads, which is then already held when one is opened.
 */
export const useStaleIds = (ids: ReadonlyArray<number>): ReadonlySet<number> => {
  const request = useRequest();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: inboxKeys.detail(id),
      queryFn: async () => request<LibraryChangeDetail>('GET', `/library-changes/${id}`),
    })),
    combine: (results) =>
      new Set(results.flatMap((result) => (result.data?.stale === true ? [result.data.id] : []))),
  });
};

/**
 * How many items wait on the user, library changes, cards, lessons and notes cleanups: the top bar's badge. Zero until the
 * lists are read.
 */
export const usePendingCount = (): number => {
  const { data } = useChanges();
  const cards = useWaiting().data;
  const lessons = useOpenLessons().data;
  const cleanups = useOpenCleanups().data;
  return (
    (data?.filter((entry) => entry.status === 'pending').length ?? 0) +
    (cards?.length ?? 0) +
    (lessons?.length ?? 0) +
    (cleanups?.length ?? 0)
  );
};

export interface Decision {
  readonly id: number;
  readonly how: 'approve' | 'reject';
  /** The owner's reason, sent with a rejection. */
  readonly note?: string;
}

/**
 * Approves or rejects a request. The answer is the request whole and is swapped into the cache;
 * a refusal (decided or replaced already, stale, a name taken, an apply that failed) re-reads the
 * request and the list, so what shows is what the server holds, and the error carries the reason.
 */
export const useDecideChange = (): UseMutationResult<LibraryChangeDetail, ApiError, Decision> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, how, note }) =>
      request<LibraryChangeDetail>(
        'POST',
        `/library-changes/${id}/${how}`,
        how === 'reject' ? { note } : undefined,
      ),
    onSuccess: (detail) => {
      swapChange(client, detail);
      // a deleted item has no row the server pushes: the Library's lists read again
      if (detail.operation === 'delete' && detail.status === 'approved') {
        inBackground(client.invalidateQueries({ queryKey: libraryKeys.all }));
      }
    },
    onError: (_error, { id }) => {
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.detail(id) }));
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.list }));
    },
  });
};

/** Every card waiting on the owner, newest first; a push keeps it current (useInboxSocket). */
export const useWaiting = (): UseQueryResult<Array<TaskView>, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useQuery({
    queryKey: inboxKeys.waiting,
    queryFn: async () =>
      loadWaiting(client, async () => request<Array<TaskView>>('GET', '/board/waiting')),
  });
};

/**
 * The cards the owner answered, or that were answered elsewhere, since the page opened. Nothing
 * reads them from the server; the cache holds them, so the query never fetches.
 */
export const useAnswered = (): ReadonlyArray<Answered> => {
  const { data } = useQuery({
    queryKey: inboxKeys.answered,
    queryFn: async () => Promise.resolve<Array<Answered>>([]),
    initialData: [],
    staleTime: Infinity,
    enabled: false,
  });
  return data;
};

/** The title of a card's plan, for the card's summary. */
export const usePlanTitle = (planId: number | null): string | null => {
  const request = useRequest();
  const { data } = useQuery({
    queryKey: inboxKeys.plan(planId ?? 0),
    queryFn: async () => request<{ title: string }>('GET', `/plans/${planId}`),
    enabled: planId !== null,
  });
  return data?.title ?? null;
};

export interface Answer {
  readonly task: TaskView;
  readonly how: 'approve' | 'reject';
  /** The owner's note: required to reject. */
  readonly note?: string;
}

/**
 * Approves or rejects a waiting card by moving it back to In progress with the owner's decision.
 * The answer is the card whole and is swapped into the cache; a refusal (the card changed since,
 * a dependency is open) swaps in the card its 409 carries, and the error carries the message.
 */
export interface AnswerResult {
  readonly current: TaskView;
  /** False when the card had been asked again meanwhile, so the answer was not recorded. */
  readonly recorded: boolean;
}

export const useAnswerCard = (): UseMutationResult<AnswerResult, ApiError, Answer> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ task, how, note }) => {
      const current = await request<TaskView>('POST', `/tasks/${task.id}/move`, {
        version: task.version,
        to: 'inProgress',
        decision: how === 'approve' ? 'approved' : 'rejected',
        ...(how === 'reject' ? { reason: note } : {}),
      });
      const recorded = recordDecision(client, {
        asked: task,
        current,
        outcome: how === 'approve' ? 'approved' : 'rejected',
        note: how === 'reject' ? (note ?? null) : null,
      });
      return { current, recorded };
    },
    onError: (error) => {
      const current = conflictCard(error);
      if (current !== null) {
        applyPushedTask(client, current);
      }
    },
  });
};

/** The approved lessons waiting on the owner, newest first; a push keeps them current (useInboxSocket). */
export const useOpenLessons = (): UseQueryResult<Array<LessonView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.lessonsOpen,
    queryFn: async () => request('GET', '/lessons?status=approved'),
  });
};

/** The lessons the owner dismissed: the archived ones whose reviewer was the owner. */
export const useDismissedLessons = (): UseQueryResult<Array<LessonView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.lessonsDecided,
    queryFn: async () => {
      const archived = await request<Array<LessonView>>('GET', '/lessons?status=archived');
      return archived.filter((lesson) => lesson.reviewedByKind === 'owner');
    },
  });
};

/** Every lesson the page has seen, by id: a lesson that left both lists stays readable from here. */
export const useSeenLessons = (): Readonly<Record<number, LessonView>> => {
  const { data } = useQuery({
    queryKey: inboxKeys.lessonsSeen,
    queryFn: async () => Promise.resolve<Record<number, LessonView>>({}),
    initialData: {},
    staleTime: Infinity,
    enabled: false,
  });
  return data;
};

const LessonConflictSchema = v.object({ error: v.string(), current: LessonViewSchema });

/** The lesson a 409 carries, when the failure is a lesson's conflict. */
export const lessonConflict = (error: unknown): LessonView | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const parsed = v.safeParse(LessonConflictSchema, error.body);
  return parsed.success ? parsed.output.current : null;
};

export interface Dismissal {
  readonly lesson: LessonView;
  /** The owner's reason, already trimmed: required. */
  readonly reason: string;
}

/**
 * Dismisses a lesson: archives it with the owner's reason, at the version the owner read. The
 * answer is the lesson whole and is swapped into the lists with no refetch; a 409 (stale version,
 * or a status it cannot move from) swaps in the `current` it carries, and the error carries the
 * message.
 */
export const useDismissLesson = (): UseMutationResult<LessonView, ApiError, Dismissal> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ lesson, reason }) =>
      request<LessonView>('PATCH', `/lessons/${lesson.id}`, {
        status: 'archived',
        reason,
        version: lesson.version,
      }),
    onSuccess: (lesson) => applyLesson(client, lesson),
    onError: (error) => {
      const current = lessonConflict(error);
      if (current !== null) {
        applyLesson(client, current);
      }
    },
  });
};
