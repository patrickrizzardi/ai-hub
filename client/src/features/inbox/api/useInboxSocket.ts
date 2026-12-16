import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { libraryKeys } from '../../library/api/cache';
import { applyLesson, lessonsKeys, onBoardPush } from '../../lessons/api/cache';
import { applyCleanup, cleanupKeys } from '../../notes/api/cleanups';
import { orgKeys } from '../../org/api/cache';
import { applyJob, applyRun, dropJob, refreshScheduler } from '../../scheduler/api/cache';
import { applyPushedEntry, inboxKeys } from './cache';
import { applyPushedTask } from './waitingCache';

/**
 * Keeps the Inbox live on every page, since the top bar's badge shows on all of them: a
 * `libraryChange` rowUpdated (a request an agent proposed, decided, replaced or failed to apply)
 * goes into the list, a `noteCleanup` rowUpdated (a notes cleanup proposed, decided or refused) moves
 * the cleanup between the open and decided lists, a `scheduledJob` or `scheduledRun` rowUpdated (a job's
 * next run moved, a run settled or marked read) goes into the Scheduler's cache and the Inbox's lists, a `lesson` rowUpdated (one recorded or reviewed) goes into the Lessons page's
 * list, a `task` rowUpdated adds the card to the waiting cards or takes it off as it
 * enters or leaves blocked on the owner, and every open that follows a gap re-reads the Inbox over
 * GET, so a push missed while the socket was down never leaves it stale. The Lessons page rides the
 * same socket: lessons reach its list through applyLesson (and the count on the top bar), and a plan's row or a card of a plan
 * reads its plans' review state again (features/lessons/api/cache.ts onBoardPush). The `orgChart` an approved
 * org chart change pushes comes in here too, since it comes from the Inbox: the chart is swapped in
 * whole, and open agent details read again, since their granted hub tools follow the lines.
 */
export const useInboxSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'libraryChange') {
        applyPushedEntry(client, message.row);
      }
      if (message?.kind === 'lesson') {
        applyLesson(client, message.row);
      }
      if (message?.kind === 'noteCleanup') {
        applyCleanup(client, message.row);
      }
      if (message?.kind === 'scheduledJob') {
        applyJob(client, message.row);
      }
      if (message?.kind === 'scheduledJobRemoved') {
        dropJob(client, message.row.id);
      }
      if (message?.kind === 'scheduledRun') {
        applyRun(client, message.row);
      }
      if (message?.kind === 'task') {
        applyPushedTask(client, message.row);
        onBoardPush(client, { kind: 'task', row: message.row });
      }
      if (message?.kind === 'boardPlan') {
        onBoardPush(client, { kind: 'boardPlan' });
      }
      if (message?.kind === 'orgChart') {
        client.setQueryData(orgKeys.chart, message.row);
        inBackground(client.invalidateQueries({ queryKey: libraryKeys.agentDetails }));
      }
    },
    onOpen: ({ reconnected }) => {
      // the sessions held as running came from pushes an earlier socket may have missed, and no read
      // answers for them: forget them, as a reload does (the next Start answers for the hub)
      client.setQueryData(cleanupKeys.started, {});
      if (reconnected) {
        inBackground(client.invalidateQueries({ queryKey: inboxKeys.all }));
        inBackground(client.invalidateQueries({ queryKey: cleanupKeys.all }));
        refreshScheduler(client);
        inBackground(client.invalidateQueries({ queryKey: lessonsKeys.all }));
      }
    },
  });
};
