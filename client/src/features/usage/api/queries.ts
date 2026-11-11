import type { UseQueryResult } from '@tanstack/react-query';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AgentUsageDetail,
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
  UsageLens,
  UsageRangeName,
  UsageRows,
  UsageSummary,
} from '@shared/validation/UsageStats';
import {
  AgentUsageDetailSchema,
  ChatUsageDetailSchema,
  PlanUsageDetailSchema,
  TaskUsageDetailSchema,
  usageLenses,
  UsageRowsSchema,
  UsageSummarySchema,
} from '@shared/validation/UsageStats';
import * as v from 'valibot';

import { inBackground } from '@/lib/background';

import { ApiError, useRequest } from '../../library/api/http';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';

/*
 * The Usage page's reads (server/transport/http/usageStats.ts, shared/validation/UsageStats.ts).
 * Every answer is read-only and nothing pushes it: the page reads on arrival, on every lens or
 * range change (each is its own key), and again after its socket reconnects. Every request carries
 * the browser's time zone, which sets where today starts and how days are bucketed. An answer that
 * does not match the contract fails the read instead of drawing wrong figures.
 */

/** Why a read failed: the hub's own refusal, or that the answer could not be read. */
export const readFailure = (error: Error): string =>
  error instanceof ApiError
    ? error.message
    : 'The hub’s answer could not be read. Reload the page to try again.';

/** The browser's IANA time zone, such as "Europe/London". */
export const browserTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

export const usageKeys = {
  all: ['usage'] as const,
  summary: (range: UsageRangeName, tz: string) => ['usage', 'summary', range, tz] as const,
  rows: (lens: UsageLens, range: UsageRangeName, tz: string) =>
    ['usage', 'rows', lens, range, tz] as const,
  agent: (agentId: number, range: UsageRangeName, tz: string) =>
    ['usage', 'agent', agentId, range, tz] as const,
  detail: (lens: DetailLens, key: string, range: UsageRangeName, tz: string) =>
    ['usage', 'detail', lens, key, range, tz] as const,
};

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

/** The header and the tiles (GET /usage/summary). */
export const useUsageSummary = (
  range: UsageRangeName,
  tz: string,
): UseQueryResult<UsageSummary, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.summary(range, tz),
    queryFn: async () =>
      v.parse(UsageSummarySchema, await request('GET', `/usage/summary?${query({ range, tz })}`)),
  });
};

/**
 * Every lens's rows for the range (GET /usage/rows): the lens switch shows each lens's count, so
 * all four are read; the open lens draws its own from the same cache.
 */
export const useUsageRows = (
  range: UsageRangeName,
  tz: string,
): Record<UsageLens, UseQueryResult<UsageRows, ApiError | Error>> => {
  const request = useRequest();
  const results = useQueries({
    queries: usageLenses.map((lens) => ({
      queryKey: usageKeys.rows(lens, range, tz),
      queryFn: async (): Promise<UsageRows> =>
        v.parse(UsageRowsSchema, await request('GET', `/usage/rows?${query({ lens, range, tz })}`)),
    })),
  });
  const [agents, chats, tasks, plans] = results;
  if (agents === undefined || chats === undefined || tasks === undefined || plans === undefined) {
    throw new Error('one result per lens');
  }
  return { agents, chats, tasks, plans };
};

/** One agent's runs and findings in the range (GET /usage/agents/:id); idle with no agent open. */
export const useAgentUsage = (
  agentId: number | null,
  range: UsageRangeName,
  tz: string,
): UseQueryResult<AgentUsageDetail, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.agent(agentId ?? 0, range, tz),
    enabled: agentId !== null,
    queryFn: async () =>
      v.parse(
        AgentUsageDetailSchema,
        await request('GET', `/usage/agents/${agentId ?? 0}?${query({ range, tz })}`),
      ),
  });
};

/** The three lenses whose rows open into a detail. */
export type DetailLens = 'chats' | 'tasks' | 'plans';

interface DetailRead<Schema extends v.GenericSchema> {
  readonly schema: Schema;
  readonly lens: DetailLens;
  readonly key: string;
  readonly range: UsageRangeName;
  readonly tz: string;
  readonly enabled: boolean;
}

const useDetail = <Schema extends v.GenericSchema>({
  schema,
  lens,
  key,
  range,
  tz,
  enabled,
}: DetailRead<Schema>): UseQueryResult<v.InferOutput<Schema>, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.detail(lens, key, range, tz),
    enabled,
    queryFn: async () =>
      v.parse(
        schema,
        await request('GET', `/usage/${lens}/${encodeURIComponent(key)}?${query({ range, tz })}`),
      ),
  });
};

/*
 * What an open row expands into (GET /usage/chats/:id, /usage/tasks/:id, /usage/plans/:id). A row
 * mounts its read only while it is open, so a closed row reads nothing; `refetch` is the error
 * line's retry. `enabled` is false for the lenses a row is not of (a row calls all three, because
 * hooks cannot be called by condition).
 */
export const useChatUsage = (
  key: string,
  range: UsageRangeName,
  tz: string,
  enabled: boolean,
): UseQueryResult<ChatUsageDetail, ApiError | Error> =>
  useDetail({ schema: ChatUsageDetailSchema, lens: 'chats', key, range, tz, enabled });

export const useTaskUsage = (
  key: string,
  range: UsageRangeName,
  tz: string,
  enabled: boolean,
): UseQueryResult<TaskUsageDetail, ApiError | Error> =>
  useDetail({ schema: TaskUsageDetailSchema, lens: 'tasks', key, range, tz, enabled });

export const usePlanUsage = (
  key: string,
  range: UsageRangeName,
  tz: string,
  enabled: boolean,
): UseQueryResult<PlanUsageDetail, ApiError | Error> =>
  useDetail({ schema: PlanUsageDetailSchema, lens: 'plans', key, range, tz, enabled });

/**
 * Reads the page again after the user's socket comes back from a gap, as every page does
 * (.claude/rules/transport-and-state.md). Nothing on this socket is for the page: its frames are
 * ignored.
 */
export const useUsageReconnect = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: () => undefined,
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: usageKeys.all }));
      }
    },
  });
};
