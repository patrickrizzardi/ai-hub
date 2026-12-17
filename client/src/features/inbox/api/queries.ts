import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { ChangeReach } from '@shared/validation/ChangeReach';
import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';
import type { SshUntil } from '@shared/validation/SshAccess';

import { useOpenCleanups } from '../../notes/api/cleanups';
import { useScheduledInbox } from '../../scheduler/api/queries';
import { libraryKeys } from '@/features/library/api/cache';
import { inBackground } from '@/lib/background';
import { conflictCard } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { Answered } from '../logic/waiting';
import { applyPushedEntry, inboxKeys, swapChange } from './cache';
import { readDetail, readEntries, readEntry, readReach } from './readChange';
import { applyPushedTask, loadWaiting, recordDecision } from './waitingCache';
import { useSocketKeptQuery } from '@/lib/socketGate';

/* Every Inbox read and write. Paths follow server/transport/http/libraryChanges.ts. */

/** Every library change request, newest first; the page splits it into waiting and decided. */
export const useChanges = (): UseQueryResult<Array<LibraryChangeEntry>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: inboxKeys.list,
    queryFn: async () => readEntries(await request('GET', '/library-changes?status=all')),
    ...kept,
  });
};

export const usePendingChanges = (): UseQueryResult<Array<LibraryChangeEntry>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: inboxKeys.pending,
    queryFn: async () => readEntries(await request('GET', '/library-changes?status=pending')),
    ...kept,
  });
};

/** One request whole: both texts, the item as it is now, and whether an approval would be refused. */
export const useChange = (id: number | null): UseQueryResult<LibraryChangeDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.detail(id ?? 0),
    queryFn: async () => readDetail(await request('GET', `/library-changes/${id}`)),
    enabled: id !== null,
  });
};

/**
 * Who a rule or runbook change reaches now and after approval, as the hub works it out with the
 * Library's own rules. Read only for a change that has a reach (`enabled`).
 */
export const useChangeReach = (
  id: number,
  enabled: boolean,
): UseQueryResult<ChangeReach, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.reach(id),
    queryFn: async () => readReach(await request('GET', `/library-changes/${id}/reach`)),
    enabled,
  });
};

/**
 * Which of the given waiting requests an approval would refuse. Only a request the server does not
 * fold (git, SSH access, toolchain) can be refused; a Library request is rebased, or carries its
 * `clash` on the list entry. The list entry cannot say, so each given request is read whole, under
 * the key the detail pane reads, which is then already held when one is opened.
 */
export const useStaleIds = (ids: ReadonlyArray<number>): ReadonlySet<number> => {
  const request = useRequest();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: inboxKeys.detail(id),
      queryFn: async () => readDetail(await request('GET', `/library-changes/${id}`)),
    })),
    combine: (results) =>
      new Set(results.flatMap((result) => (result.data?.stale === true ? [result.data.id] : []))),
  });
};

/**
 * How many items wait on the user, library changes, cards, notes cleanups and scheduled jobs' reports: the top bar's badge. Zero until the
 * lists are read.
 */
export const usePendingCount = (): number => {
  const { data } = usePendingChanges();
  const cards = useWaiting().data;
  const cleanups = useOpenCleanups().data;
  const scheduled = useScheduledInbox('open').data;
  return (
    (data?.length ?? 0) + (cards?.length ?? 0) + (cleanups?.length ?? 0) + (scheduled?.length ?? 0)
  );
};

/**
 * The body of a decision: a rejection carries its note; an approval the revision the owner read
 * (so a card written to since is refused, not applied unseen) and the owner's edited timer.
 */
const decisionBody = ({
  how,
  note,
  until,
  revision,
}: Decision): { note: string | undefined } | { until?: SshUntil; revision?: number } => {
  if (how === 'reject') {
    return { note };
  }
  return {
    ...(until === undefined ? {} : { until }),
    ...(revision === undefined ? {} : { revision }),
  };
};

export interface Decision {
  readonly id: number;
  readonly how: 'approve' | 'reject';
  /** The owner's reason, sent with a rejection. */
  readonly note?: string;
  /** The timer the owner set on approving an SSH access request; left out, the hub grants what was asked. */
  readonly until?: SshUntil;
  /** The card's revision as the owner read it (its authors.length), sent with an approval. */
  readonly revision?: number;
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
    mutationFn: async (decision) =>
      request<LibraryChangeDetail>(
        'POST',
        `/library-changes/${decision.id}/${decision.how}`,
        decisionBody(decision),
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
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.pending }));
    },
  });
};

/** Tells the hub the owner opened a request, which clears its "updated" mark; the answer is its entry. */
export const useMarkOpened = (): UseMutationResult<LibraryChangeEntry, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => readEntry(await request('POST', `/library-changes/${id}/opened`)),
    onSuccess: (entry) => {
      applyPushedEntry(client, entry);
    },
  });
};

/** Every card waiting on the owner, newest first; a push keeps it current (useInboxSocket). */
export const useWaiting = (): UseQueryResult<Array<TaskView>, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: inboxKeys.waiting,
    queryFn: async () =>
      loadWaiting(client, async () => request<Array<TaskView>>('GET', '/board/waiting')),
    ...kept,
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
