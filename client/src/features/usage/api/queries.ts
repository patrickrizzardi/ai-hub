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

/*
 * The Usage page's reads (server/transport/http/usageStats.ts, shared/validation/UsageStats.ts and
 * UsageTabs.ts, UsageCards.ts).
 * Every answer is read-only and nothing pushes it: the page reads the user's accounts on arrival,
 * then the figures of the account in view, again on every lens, range or account change (each is
 * its own key), and everything again after its socket reconnects. Every request carries the
 * browser's time zone, which sets where today starts and how days are bucketed, and the account it
 * counts; the Rules and picker tab counts the user's own records and names no account. An answer that does not match the contract fails the read instead of drawing wrong
 * figures.
 */

/** Why a read failed: the hub's own refusal, or that the answer could not be read. */
export const readFailure = (error: Error): string =>
  error instanceof ApiError
    ? error.message
    : 'The hub’s answer could not be read. Reload the page to try again.';

/** The browser's IANA time zone, such as "Europe/London". */
export const browserTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * What every figure read is for: the account it counts (null for a user with no account, whose
 * reads name none), the range and the browser's time zone. `ready` is false until the accounts
 * have been read and the account chosen, and no figure is read before then.
 */
export interface UsageScope {
  readonly accountId: number | null;
  readonly range: UsageRangeName;
  readonly tz: string;
  readonly ready: boolean;
}

/** A scope's part of a cache key: one key per account, range and zone. */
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
  // the user's own figures: no account in the key, so another account finds the same entry
  rules: (purpose: string, range: UsageRangeName, tz: string) =>
    ['usage', 'rules', purpose, range, tz] as const,
};

/** A read's query string: its own parameters, the range and zone, and the account when there is one. */
export const usageQuery = (scope: UsageScope, params: Record<string, string> = {}): string =>
  new URLSearchParams({
    ...params,
    range: scope.range,
    tz: scope.tz,
    ...(scope.accountId === null ? {} : { accountId: String(scope.accountId) }),
  }).toString();

/** The user's accounts, for the account switch and the account line (GET /usage/accounts). */
export const useUsageAccounts = (): UseQueryResult<UsageAccounts, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.accounts,
    queryFn: async () => v.parse(UsageAccountsSchema, await request('GET', '/usage/accounts')),
  });
};

/** The header and the tiles (GET /usage/summary). */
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

/**
 * Every lens's rows for the range (GET /usage/rows): the lens switch shows each lens's count, so
 * all four are read; the open lens draws its own from the same cache.
 */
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

/**
 * The Agents lens's rows alone, from the same cache entry as the page's: the Efficiency tab reads
 * each agent's model, effort and whether it reviews from them, which its own rows do not carry.
 */
export const useAgentRows = (scope: UsageScope): UseQueryResult<UsageRows, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.rows('agents', scope),
    enabled: scope.ready,
    queryFn: async (): Promise<UsageRows> => readRows(request, 'agents', scope),
  });
};

/** One agent's runs and findings in the range (GET /usage/agents/:id); idle with no agent open. */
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

/**
 * The Efficiency tab (GET /usage/tabs/efficiency): per agent or per model. Each view, account, range
 * and zone is its own key, so switching one back finds it cached.
 */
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

/** The Reliability tab (GET /usage/tabs/reliability), one key per account, range and zone. */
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

/** The Waiting tab (GET /usage/tabs/waiting), one key per account, range and zone. */
export const useWaiting = (scope: UsageScope): UseQueryResult<UsageWaiting, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.waiting(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageWaitingSchema, await request('GET', `/usage/tabs/waiting?${usageQuery(scope)}`)),
  });
};

/** The Quality tab (GET /usage/tabs/quality), one key per account, range and zone. */
export const useQuality = (scope: UsageScope): UseQueryResult<UsageQuality, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.quality(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageQualitySchema, await request('GET', `/usage/tabs/quality?${usageQuery(scope)}`)),
  });
};

/**
 * The Trends tab (GET /usage/tabs/trends): one metric split by agent or by model. Each metric,
 * split, account, range and zone is its own key, so switching one back finds it cached.
 */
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

/** The Tools tab (GET /usage/tabs/tools), one key per account, range and zone. */
export const useTools = (scope: UsageScope): UseQueryResult<UsageTools, ApiError | Error> => {
  const request = useRequest();
  return useQuery({
    queryKey: usageKeys.tools(scope),
    enabled: scope.ready,
    queryFn: async () =>
      v.parse(UsageToolsSchema, await request('GET', `/usage/tabs/tools?${usageQuery(scope)}`)),
  });
};

/**
 * The Rules and picker tab (GET /usage/tabs/rules). Its figures are the user's own, whichever
 * account a session ran on, so the request names no account and nothing waits for the accounts to be
 * read. The purpose of call defaults to relevance, the only one the hub makes, and is named in the
 * request only when it is another.
 */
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

/** The three lenses whose rows open into a detail. */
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

/*
 * What an open row expands into (GET /usage/chats/:id, /usage/tasks/:id, /usage/plans/:id). A row
 * mounts its read only while it is open, so a closed row reads nothing; `refetch` is the error
 * line's retry. `enabled` is false for the lenses a row is not of (a row calls all three, because
 * hooks cannot be called by condition).
 */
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
