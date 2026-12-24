import type { ResourceHistory, ResourceUsageLive } from '@shared/validation/ResourceUsage';
import {
  ResourceHistorySchema,
  ResourceUsageLiveSchema,
  ResourceUsageMessageSchema,
} from '@shared/validation/ResourceUsage';
import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import * as v from 'valibot';

import { inBackground } from '@/lib/background';
import { useDocumentVisible } from '@/lib/useDocumentVisible';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import type { HistoryRangeName } from '../logic/machineHistory';
import { historyWindow } from '../logic/machineHistory';
import { usageKeys } from './queries';

/*
 * The Machine tab's reads (server/modules/resourceUsage, shared/validation/ResourceUsage.ts). The
 * live answer is read over GET when the tab opens and after every reconnect; between those the hub
 * pushes each sampler cycle's answer to the connections that sent resourceWatch, so nothing polls.
 * A push that says a minute closed also re-reads the history ranges that reach up to now. History
 * is one project's range, read when asked for. Both answers are checked against the contract, so
 * one that does not match fails the read instead of drawing wrong figures.
 */

export const machineKeys = {
  live: [...usageKeys.all, 'machine', 'live'] as const,
  historyAll: [...usageKeys.all, 'machine', 'history'] as const,
  history: (projectId: string, range: HistoryRangeName) =>
    [...machineKeys.historyAll, projectId, range] as const,
};

const readFrame = (data: unknown): unknown => {
  if (typeof data !== 'string') return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
};

const watchFrame = JSON.stringify({ type: 'resourceWatch' });
const unwatchFrame = JSON.stringify({ type: 'resourceUnwatch' });

const useResourceWatch = (): void => {
  const client = useQueryClient();
  const visible = useDocumentVisible();
  const hiddenSinceWatch = useRef(false);
  const connection = useReconnectingSocket({
    onOpen: ({ reconnected }) => {
      if (document.visibilityState === 'hidden') return;
      connection.send(watchFrame);
      if (reconnected) {
        inBackground(client.invalidateQueries({ queryKey: machineKeys.live }));
        inBackground(client.invalidateQueries({ queryKey: machineKeys.historyAll }));
      }
    },
    onFrame: (data) => {
      const pushed = v.safeParse(ResourceUsageMessageSchema, readFrame(data));
      if (!pushed.success) return;
      client.setQueryData<ResourceUsageLive>(machineKeys.live, pushed.output.row);
      if (pushed.output.minuteClosed) {
        inBackground(
          client.invalidateQueries({
            queryKey: machineKeys.historyAll,
            predicate: ({ queryKey }) => queryKey[4] !== 'yesterday',
          }),
        );
      }
    },
  });
  useLayoutEffect(() => {
    if (!visible) {
      hiddenSinceWatch.current = true;
      return undefined;
    }
    if (hiddenSinceWatch.current) {
      hiddenSinceWatch.current = false;
      connection.send(watchFrame);
      inBackground(client.invalidateQueries({ queryKey: machineKeys.live }));
      inBackground(client.invalidateQueries({ queryKey: machineKeys.historyAll }));
    }
    return (): void => {
      hiddenSinceWatch.current = true;
      connection.send(unwatchFrame);
    };
  }, [visible, client, connection]);
};

/** The live answer (GET /resource-usage), kept current by the hub's resourceUsage pushes. */
export const useResourceLive = (): UseQueryResult<ResourceUsageLive, ApiError | Error> => {
  const request = useRequest();
  useResourceWatch();
  return useQuery({
    queryKey: machineKeys.live,
    queryFn: async () => v.parse(ResourceUsageLiveSchema, await request('GET', '/resource-usage')),
  });
};

/**
 * One project's history for a range (GET /resource-usage/history); `projectId` is a project id as
 * a string, or "none" for the sessions with no project. The window is worked out when the read
 * runs, so a read again always reaches up to the moment it is made.
 */
export const useResourceHistory = (
  projectId: string | null,
  range: HistoryRangeName,
): UseQueryResult<ResourceHistory, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: machineKeys.history(projectId ?? '', range),
    enabled: projectId !== null,
    queryFn: async () => {
      const { from, to } = historyWindow(range, Date.now());
      const query = new URLSearchParams({ projectId: projectId ?? '', from, to });
      return v.parse(
        ResourceHistorySchema,
        await request('GET', `/resource-usage/history?${query.toString()}`),
      );
    },
  });
};
