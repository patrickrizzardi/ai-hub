import type { ResourceHistory, ResourceUsageLive } from '@shared/validation/ResourceUsage';
import {
  RESOURCE_SAMPLE_INTERVAL_MS,
  ResourceHistorySchema,
  ResourceUsageLiveSchema,
} from '@shared/validation/ResourceUsage';
import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import * as v from 'valibot';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { HistoryRangeName } from '../logic/machineHistory';
import { historyWindow } from '../logic/machineHistory';
import { usageKeys } from './queries';

/*
 * The Machine tab's reads (server/modules/resourceUsage, shared/validation/ResourceUsage.ts). The
 * live answer is read again every 5 s, the sampler's own interval, and TanStack Query pauses that
 * timer while the browser tab is hidden (refetchIntervalInBackground stays off), so a tab nobody
 * is looking at costs the hub nothing. History is one project's range, read when asked for and
 * again each minute while the range reaches up to now. Both answers are checked against the
 * contract, so one that does not match fails the read instead of drawing wrong figures.
 */

export const machineKeys = {
  live: [...usageKeys.all, 'machine', 'live'] as const,
  history: (projectId: string, range: HistoryRangeName) =>
    [...usageKeys.all, 'machine', 'history', projectId, range] as const,
};

/** How often a history range that reaches up to now is read again. */
const HISTORY_REFRESH_MS = 60_000;

/** The live answer (GET /resource-usage), read every 5 s while the browser tab is visible. */
export const useResourceLive = (): UseQueryResult<ResourceUsageLive, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: machineKeys.live,
    refetchInterval: RESOURCE_SAMPLE_INTERVAL_MS,
    refetchIntervalInBackground: false,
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
    refetchInterval: range === 'yesterday' ? false : HISTORY_REFRESH_MS,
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
