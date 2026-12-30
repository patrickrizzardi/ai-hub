import type { UseQueryResult } from '@tanstack/react-query';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AgentUsageDetail,
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
  UsageAccounts,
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
  UsageAccountsSchema,
  usageLenses,
  UsageRowsSchema,
  UsageSummarySchema,
} from '@shared/validation/UsageStats';
import { modelCallPurpose } from '@shared/validation/ModelCall';
import type { UsageQuality, UsageWaiting } from '@shared/validation/UsageCards';
import { UsageQualitySchema, UsageWaitingSchema } from '@shared/validation/UsageCards';
import type {
  EfficiencyView,
  TrendMetric,
  TrendSplit,
  UsageEfficiency,
  UsageReliability,
  UsageTrends,
} from '@shared/validation/UsageTabs';
import {
  UsageEfficiencySchema,
  UsageReliabilitySchema,
  UsageTrendsSchema,
} from '@shared/validation/UsageTabs';
import type { UsagePicker } from '@shared/validation/UsagePicker';
import { UsagePickerSchema } from '@shared/validation/UsagePicker';
import type { UsageTools } from '@shared/validation/UsageTools';
import { UsageToolsSchema } from '@shared/validation/UsageTools';
import * as v from 'valibot';

import { inBackground } from '@/lib/background';

import { ApiError, useRequest } from '../../library/api/http';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';

export const readFailure = (error: Error): string =>
  error instanceof ApiError
    ? error.message
    : 'The hub’s answer could not be read. Reload the page to try again.';

export const browserTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

export interface UsageScope {
  readonly accountId: number | null;
  readonly range: UsageRangeName;
  readonly tz: string;
  readonly ready: boolean;
}

const scopeKey = ({ accountId, range, tz }: UsageScope) =>
  [accountId ?? 'none', range, tz] as const;

export const usageKeys = {
  all: ['usage'] as const,
  accounts: ['usage', 'accounts'] as const,
  summary: (scope: UsageScope) => ['usage', 'summary', ...scopeKey(scope)] as const,
  rows: (lens: UsageLens, scope: UsageScope) =>
    ['usage', 'rows', lens, ...scopeKey(scope)] as const,
  agent: (agentId: number, scope: UsageScope) =>
    ['usage', 'agent', agentId, ...scopeKey(scope)] as const,
  detail: (lens: DetailLens, key: string, scope: UsageScope) =>
    ['usage', 'detail', lens, key, ...scopeKey(scope)] as const,
  efficiency: (view: EfficiencyView, scope: UsageScope) =>
    ['usage', 'efficiency', view, ...scopeKey(scope)] as const,
  reliability: (scope: UsageScope) => ['usage', 'reliability', ...scopeKey(scope)] as const,
  waiting: (scope: UsageScope) => ['usage', 'waiting', ...scopeKey(scope)] as const,
  quality: (scope: UsageScope) => ['usage', 'quality', ...scopeKey(scope)] as const,
  trends: (metric: TrendMetric, split: TrendSplit, scope: UsageScope) =>
    ['usage', 'trends', metric, split, ...scopeKey(scope)] as const,
  tools: (scope: UsageScope) => ['usage', 'tools', ...scopeKey(scope)] as const,
  rules: (purpose: string, range: UsageRangeName, tz: string) =>
    ['usage', 'rules', purpose, range, tz] as const,
};

export const usageQuery = (scope: UsageScope, params: Record<string, string> = {}): string =>
  new URLSearchParams({
    ...params,
    range: scope.range,
    tz: scope.tz,
    ...(scope.accountId === null ? {} : { accountId: String(scope.accountId) }),
  }).toString();

export const useUsageAccounts = (): UseQueryResult<UsageAccounts, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.accounts,
    queryFn: async () => v.parse(UsageAccountsSchema, await request('GET', '/usage/accounts')),
  });
};

export const useUsageSummary = (
  scope: UsageScope,
): UseQueryResult<UsageSummary, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.summary(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageSummarySchema, await request('GET', `/usage/summary?${usageQuery(scope)}`)),
  });
};

const readRows = async (
  request: ReturnType<typeof useRequest>,
  lens: UsageLens,
  scope: UsageScope,
): Promise<UsageRows> =>
  v.parse(UsageRowsSchema, await request('GET', `/usage/rows?${usageQuery(scope, { lens })}`));

export const useUsageRows = (
  scope: UsageScope,
): Record<UsageLens, UseQueryResult<UsageRows, ApiError | Error>> => {
  const request = useRequest();
  const results = useQueries({
    queries: usageLenses.map((lens) => ({
      queryKey: usageKeys.rows(lens, scope),
      enabled: scope.ready,
      queryFn: async (): Promise<UsageRows> => readRows(request, lens, scope),
    })),
  });
  const [agents, chats, tasks, plans] = results;
  if (agents === undefined || chats === undefined || tasks === undefined || plans === undefined) {
    throw new Error('one result per lens');
  }
  return { agents, chats, tasks, plans };
};

export const useAgentRows = (scope: UsageScope): UseQueryResult<UsageRows, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.rows('agents', scope),
    enabled: scope.ready,
    queryFn: async (): Promise<UsageRows> => readRows(request, 'agents', scope),
  });
};

export const useAgentUsage = (
  agentId: number | null,
  scope: UsageScope,
): UseQueryResult<AgentUsageDetail, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.agent(agentId ?? 0, scope),
    enabled: agentId !== null && scope.ready,
    queryFn: async () =>
      v.parse(
        AgentUsageDetailSchema,
        await request('GET', `/usage/agents/${agentId ?? 0}?${usageQuery(scope)}`),
      ),
  });
};

export const useEfficiency = (
  view: EfficiencyView,
  scope: UsageScope,
): UseQueryResult<UsageEfficiency, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.efficiency(view, scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(
        UsageEfficiencySchema,
        await request('GET', `/usage/tabs/efficiency?${usageQuery(scope, { view })}`),
      ),
  });
};

export const useReliability = (
  scope: UsageScope,
): UseQueryResult<UsageReliability, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.reliability(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(
        UsageReliabilitySchema,
        await request('GET', `/usage/tabs/reliability?${usageQuery(scope)}`),
      ),
  });
};

export const useWaiting = (scope: UsageScope): UseQueryResult<UsageWaiting, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.waiting(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageWaitingSchema, await request('GET', `/usage/tabs/waiting?${usageQuery(scope)}`)),
  });
};

export const useQuality = (scope: UsageScope): UseQueryResult<UsageQuality, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.quality(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageQualitySchema, await request('GET', `/usage/tabs/quality?${usageQuery(scope)}`)),
  });
};

export const useTrends = (
  metric: TrendMetric,
  split: TrendSplit,
  scope: UsageScope,
): UseQueryResult<UsageTrends, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.trends(metric, split, scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(
        UsageTrendsSchema,
        await request('GET', `/usage/tabs/trends?${usageQuery(scope, { metric, split })}`),
      ),
  });
};

export const useTools = (scope: UsageScope): UseQueryResult<UsageTools, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.tools(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageToolsSchema, await request('GET', `/usage/tabs/tools?${usageQuery(scope)}`)),
  });
};

export const useRules = (
  range: UsageRangeName,
  tz: string,
  purpose: string = modelCallPurpose.RELEVANCE,
): UseQueryResult<UsagePicker, ApiError | Error> => {
  const request = useRequest();
  const scope: UsageScope = { accountId: null, range, tz, ready: true };
  return useQuery({
    queryKey: usageKeys.rules(purpose, range, tz),
    queryFn: async () =>
      v.parse(
        UsagePickerSchema,
        await request(
          'GET',
          `/usage/tabs/rules?${usageQuery(scope, purpose === modelCallPurpose.RELEVANCE ? {} : { purpose })}`,
        ),
      ),
  });
};

export type DetailLens = 'chats' | 'tasks' | 'plans';

interface DetailRead<Schema extends v.GenericSchema> {
  readonly schema: Schema;
  readonly lens: DetailLens;
  readonly key: string;
  readonly scope: UsageScope;
  readonly enabled: boolean;
}

const useDetail = <Schema extends v.GenericSchema>({
  schema,
  lens,
  key,
  scope,
  enabled,
}: DetailRead<Schema>): UseQueryResult<v.InferOutput<Schema>, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.detail(lens, key, scope),
    enabled: enabled && scope.ready,
    queryFn: async () =>
      v.parse(
        schema,
        await request('GET', `/usage/${lens}/${encodeURIComponent(key)}?${usageQuery(scope)}`),
      ),
  });
};

export const useChatUsage = (
  key: string,
  scope: UsageScope,
  enabled: boolean,
): UseQueryResult<ChatUsageDetail, ApiError | Error> =>
  useDetail({ schema: ChatUsageDetailSchema, lens: 'chats', key, scope, enabled });

export const useTaskUsage = (
  key: string,
  scope: UsageScope,
  enabled: boolean,
): UseQueryResult<TaskUsageDetail, ApiError | Error> =>
  useDetail({ schema: TaskUsageDetailSchema, lens: 'tasks', key, scope, enabled });

export const usePlanUsage = (
  key: string,
  scope: UsageScope,
  enabled: boolean,
): UseQueryResult<PlanUsageDetail, ApiError | Error> =>
  useDetail({ schema: PlanUsageDetailSchema, lens: 'plans', key, scope, enabled });

export const useUsageReconnect = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: () => undefined,
    onOpen: () => {
      inBackground(client.invalidateQueries({ queryKey: usageKeys.all }));
    },
  });
};
