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

export const useResourceLive = (): UseQueryResult<ResourceUsageLive, ApiError | Error> => {
  const request = useRequest();
  useResourceWatch();
  return useQuery({
    queryKey: machineKeys.live,
    queryFn: async () => v.parse(ResourceUsageLiveSchema, await request('GET', '/resource-usage')),
  });
};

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
