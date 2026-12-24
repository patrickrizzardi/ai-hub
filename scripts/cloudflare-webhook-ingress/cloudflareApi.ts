import { HUB_HOST, ZONE_NAME } from './desired';
import { PlanError } from './plan';
import type { Action, LiveAccessApp, LiveState, LiveWafRule } from './plan';

const API_BASE = 'https://api.cloudflare.com/client/v4';
const CUSTOM_RULES_PHASE = 'http_request_firewall_custom';

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>;

export class CloudflareApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface Envelope<Result> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  result: Result;
  result_info?: { total_pages: number };
}

export interface CloudflareClient {
  request: <Result>(method: string, path: string, body?: unknown) => Promise<Envelope<Result>>;
}

export const createCloudflareClient = (
  token: string,
  fetchFunction: FetchFunction = fetch,
): CloudflareClient => ({
  request: async <Result>(method: string, path: string, body?: unknown) => {
    const response = await fetchFunction(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const envelope = (await response.json()) as Envelope<Result>;
    if (!response.ok || !envelope.success) {
      const reasons = envelope.errors.map((error) => `${error.code} ${error.message}`).join('; ');
      throw new CloudflareApiError(
        `${method} ${path} answered ${response.status}: ${reasons}`,
        response.status,
      );
    }
    return envelope;
  },
});

interface ZoneRecord {
  id: string;
  account: { id: string };
}

export interface ZoneAndAccountIds {
  accountId: string;
  zoneId: string;
}

export const readZoneAndAccountIds = async (
  client: CloudflareClient,
): Promise<ZoneAndAccountIds> => {
  const zones = (
    await client.request<Array<ZoneRecord>>('GET', `/zones?name=${encodeURIComponent(ZONE_NAME)}`)
  ).result;
  const [zone] = zones;
  if (zones.length !== 1 || zone === undefined) {
    throw new PlanError(
      `expected exactly one zone named ${ZONE_NAME}, the token sees ${zones.length}`,
    );
  }
  return { accountId: zone.account.id, zoneId: zone.id };
};

export const readLiveState = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
): Promise<LiveState> => {
  const apps: Array<LiveAccessApp> = [];
  for (let page = 1; ; page += 1) {
    const envelope = await client.request<Array<LiveAccessApp>>(
      'GET',
      `/accounts/${ids.accountId}/access/apps?per_page=100&page=${page}`,
    );
    apps.push(...envelope.result);
    if (page >= (envelope.result_info?.total_pages ?? 1)) break;
  }
  const hubApps = apps.filter((app) =>
    app.destinations.some(
      (destination) => destination.type === 'public' && destination.uri === HUB_HOST,
    ),
  );
  const [hubApp] = hubApps;
  if (hubApps.length !== 1 || hubApp === undefined) {
    throw new PlanError(
      `expected exactly one Access app with the public destination ${HUB_HOST}, found ${hubApps.length}`,
    );
  }

  let wafRulesetId: string | null = null;
  let wafRules: Array<LiveWafRule> = [];
  try {
    const entryPoint = (
      await client.request<{ id: string; rules?: Array<LiveWafRule> }>(
        'GET',
        `/zones/${ids.zoneId}/rulesets/phases/${CUSTOM_RULES_PHASE}/entrypoint`,
      )
    ).result;
    wafRulesetId = entryPoint.id;
    wafRules = entryPoint.rules ?? [];
  } catch (error) {
    if (!(error instanceof CloudflareApiError) || error.status !== 404) throw error;
  }
  return { hubApp, wafRulesetId, wafRules };
};

interface WriteRequest {
  method: string;
  path: string;
  body?: unknown;
}

const writeRequestFor = (ids: ZoneAndAccountIds, action: Action): WriteRequest => {
  const zonePath = `/zones/${ids.zoneId}`;
  switch (action.kind) {
    case 'update-access-app':
      return {
        method: 'PUT',
        path: `/accounts/${ids.accountId}/access/apps/${action.appId}`,
        body: action.body,
      };
    case 'create-waf-ruleset':
      return {
        method: 'PUT',
        path: `${zonePath}/rulesets/phases/${CUSTOM_RULES_PHASE}/entrypoint`,
        body: { rules: [action.rule] },
      };
    case 'create-waf-rule':
      return {
        method: 'POST',
        path: `${zonePath}/rulesets/${action.rulesetId}/rules`,
        body: action.rule,
      };
    case 'update-waf-rule':
      return {
        method: 'PATCH',
        path: `${zonePath}/rulesets/${action.rulesetId}/rules/${action.ruleId}`,
        body: action.rule,
      };
    case 'delete-waf-rule':
      return {
        method: 'DELETE',
        path: `${zonePath}/rulesets/${action.rulesetId}/rules/${action.ruleId}`,
      };
    default:
      throw new PlanError(`unknown action ${JSON.stringify(action)}`);
  }
};

export const applyAction = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
  action: Action,
): Promise<void> => {
  const { method, path, body } = writeRequestFor(ids, action);
  await client.request(method, path, body);
};
