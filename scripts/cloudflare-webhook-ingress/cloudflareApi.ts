import { HUB_HOST, ZONE_NAME } from './desired';
import { classifyApps, PlanError } from './plan';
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

const readAccessApps = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
): Promise<Array<LiveAccessApp>> => {
  const apps: Array<LiveAccessApp> = [];
  for (let page = 1; ; page += 1) {
    const envelope = await client.request<Array<LiveAccessApp>>(
      'GET',
      `/accounts/${ids.accountId}/access/apps?per_page=100&page=${page}`,
    );
    apps.push(...envelope.result);
    if (page >= (envelope.result_info?.total_pages ?? 1)) break;
  }
  return apps;
};

export const readLiveState = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
): Promise<LiveState> => {
  const { protectedApps, webhookApp } = classifyApps(await readAccessApps(client, ids));
  if (protectedApps.length === 0) {
    throw new PlanError(
      `no Access app has the public destination ${HUB_HOST}; the hub is not published the way docs/lan.md says, so nothing is changed`,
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
  return { protectedApps, webhookApp, wafRulesetId, wafRules };
};

interface WriteRequest {
  method: string;
  path: string;
  body?: unknown;
}

const writeRequestFor = (ids: ZoneAndAccountIds, action: Action): WriteRequest => {
  const zonePath = `/zones/${ids.zoneId}`;
  const appsPath = `/accounts/${ids.accountId}/access/apps`;
  switch (action.kind) {
    case 'create-access-app':
      return { method: 'POST', path: appsPath, body: action.app };
    case 'delete-access-app':
      return { method: 'DELETE', path: `${appsPath}/${action.appId}` };
    case 'create-access-policy':
      return { method: 'POST', path: `${appsPath}/${action.appId}/policies`, body: action.policy };
    case 'update-access-policy':
      return {
        method: 'PUT',
        path: `${appsPath}/${action.appId}/policies/${action.policyId}`,
        body: action.policy,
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

const assertNoWriteToProtectedApp = (
  request: WriteRequest,
  protectedApps: Array<LiveAccessApp>,
): void => {
  const touched = protectedApps.find((app) => request.path.includes(`/access/apps/${app.id}`));
  if (request.method !== 'GET' && touched !== undefined) {
    throw new PlanError(
      `refusing ${request.method} ${request.path}: it writes to the Access app ${touched.name}, which protects ${HUB_HOST} and is never changed by this script`,
    );
  }
};

export const applyAction = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
  action: Action,
  protectedApps: Array<LiveAccessApp>,
): Promise<void> => {
  const request = writeRequestFor(ids, action);
  assertNoWriteToProtectedApp(request, protectedApps);
  const { result } = await client.request<{ id: string }>(
    request.method,
    request.path,
    request.body,
  );
  if (action.kind === 'create-access-app') {
    const policyRequest = {
      method: 'POST',
      path: `/accounts/${ids.accountId}/access/apps/${result.id}/policies`,
    };
    assertNoWriteToProtectedApp(policyRequest, protectedApps);
    await client.request(policyRequest.method, policyRequest.path, action.policy);
  }
};
