import { describe, expect, test } from 'bun:test';
import {
  applyAction,
  CloudflareApiError,
  createCloudflareClient,
  readLiveState,
} from './cloudflareApi';
import type { FetchFunction } from './cloudflareApi';
import {
  ACCESS_APP_NAME,
  HUB_HOST,
  WAF_RULE_DESCRIPTION,
  WEBHOOK_ACCESS_APP,
  WEBHOOK_BYPASS_POLICY,
  WEBHOOK_WAF_SKIP_RULE,
} from './desired';
import { classifyApps, PlanError, planInstall, planRemoval, protectedAppsChanged } from './plan';
import type { LiveAccessApp, LiveState, LiveWafRule } from './plan';

const loginApp = (): LiveAccessApp => ({
  id: 'login-app',
  name: 'ai-hub-main',
  updated_at: 'then',
  destinations: [{ type: 'public', uri: HUB_HOST }],
  policies: [{ id: 'patrick-only', decision: 'allow' }],
});

const webhookApp = (changes: Partial<LiveAccessApp> = {}): LiveAccessApp => ({
  id: 'webhook-app',
  name: ACCESS_APP_NAME,
  destinations: WEBHOOK_ACCESS_APP.destinations.map((destination) => ({ ...destination })),
  policies: [{ id: 'bypass-1', ...WEBHOOK_BYPASS_POLICY }],
  ...changes,
});

const ownRule = (changes: Partial<LiveWafRule> = {}): LiveWafRule => ({
  id: 'rule-1',
  description: WAF_RULE_DESCRIPTION,
  action: 'skip',
  action_parameters: { ...WEBHOOK_WAF_SKIP_RULE.action_parameters },
  expression: WEBHOOK_WAF_SKIP_RULE.expression,
  enabled: true,
  ...changes,
});

const installedState = (): LiveState => ({
  protectedApps: [loginApp()],
  webhookApp: webhookApp(),
  wafRulesetId: 'ruleset-1',
  wafRules: [ownRule()],
});

const kinds = (actions: ReturnType<typeof planInstall>): Array<string> =>
  actions.map((action) => action.kind);

describe('what the install opens', () => {
  test('High: opens one exact path on one host, and only POST skips the edge checks', () => {
    expect(WEBHOOK_ACCESS_APP.destinations).toEqual([
      { type: 'public', uri: 'hub.redact.digital/api/v1/webhooks/github' },
    ]);
    expect(WEBHOOK_WAF_SKIP_RULE.expression).toBe(
      '(http.host eq "hub.redact.digital" and http.request.uri.path eq "/api/v1/webhooks/github" and http.request.method eq "POST")',
    );
    expect(WEBHOOK_WAF_SKIP_RULE.action_parameters).toEqual({
      phases: ['http_request_firewall_managed'],
      products: ['securityLevel', 'bic'],
    });
  });
});

describe('planInstall', () => {
  test('creates the app and the WAF entry point when nothing is there', () => {
    const live: LiveState = {
      protectedApps: [loginApp()],
      webhookApp: null,
      wafRulesetId: null,
      wafRules: [],
    };
    expect(kinds(planInstall(live))).toEqual(['create-access-app', 'create-waf-ruleset']);
  });

  test('plans nothing when everything is in place', () => {
    expect(planInstall(installedState())).toEqual([]);
  });

  test('adds to an existing WAF entry point and keeps the rules of others', () => {
    const live = installedState();
    live.wafRules = [ownRule({ id: 'someone-elses', description: 'block bad bots' })];
    expect(kinds(planInstall(live))).toEqual(['create-waf-rule']);
  });

  test('High: a bypass app whose path was widened by hand is replaced, not trusted', () => {
    const live = installedState();
    live.webhookApp = webhookApp({ destinations: [{ type: 'public', uri: HUB_HOST }] });
    expect(kinds(planInstall(live))).toEqual(['delete-access-app', 'create-access-app']);
  });

  test('High: a bypass policy changed to allow something else is put back', () => {
    const live = installedState();
    live.webhookApp = webhookApp({
      policies: [{ id: 'bypass-1', ...WEBHOOK_BYPASS_POLICY, decision: 'allow' }],
    });
    expect(kinds(planInstall(live))).toEqual(['update-access-policy']);
  });

  test('re-adds a missing bypass policy to the app', () => {
    const live = installedState();
    live.webhookApp = webhookApp({ policies: [] });
    expect(kinds(planInstall(live))).toEqual(['create-access-policy']);
  });

  test('puts a hand-widened WAF rule back to its declared form', () => {
    const live = installedState();
    live.wafRules = [ownRule({ expression: 'http.host eq "hub.redact.digital"' })];
    expect(kinds(planInstall(live))).toEqual(['update-waf-rule']);
  });

  test('accepts the expression as Cloudflare reformats it', () => {
    const live = installedState();
    live.wafRules = [ownRule({ expression: WEBHOOK_WAF_SKIP_RULE.expression.slice(1, -1) })];
    expect(planInstall(live)).toEqual([]);
  });

  test('refuses when two WAF rules carry the script description', () => {
    const live = installedState();
    live.wafRules = [ownRule(), ownRule({ id: 'rule-2' })];
    expect(() => planInstall(live)).toThrow(PlanError);
  });
});

describe('planRemoval', () => {
  test('High: deletes only its own app and its own rule, never the login app or others rules', () => {
    const live = installedState();
    live.wafRules = [ownRule(), ownRule({ id: 'someone-elses', description: 'block bad bots' })];
    const actions = planRemoval(live);
    expect(actions).toMatchObject([
      { kind: 'delete-access-app', appId: 'webhook-app' },
      { kind: 'delete-waf-rule', ruleId: 'rule-1' },
    ]);
  });

  test('plans nothing when nothing of ours is there', () => {
    const live: LiveState = {
      protectedApps: [loginApp()],
      webhookApp: null,
      wafRulesetId: 'ruleset-1',
      wafRules: [],
    };
    expect(planRemoval(live)).toEqual([]);
  });
});

describe('the login app is never written', () => {
  test('High: classifyApps refuses an app of our name that covers the whole host', () => {
    const clash = { ...loginApp(), name: ACCESS_APP_NAME };
    expect(() => classifyApps([clash])).toThrow(PlanError);
  });

  test('High: applyAction refuses a write aimed at the login app and sends nothing', async () => {
    const sent: Array<string> = [];
    const client = createCloudflareClient('token', async (url) => {
      sent.push(url);
      return new Response('{}');
    });
    const ids = { accountId: 'acct', zoneId: 'zone' };
    const writes = [
      { kind: 'delete-access-app', summary: '', appId: 'login-app' },
      {
        kind: 'create-access-policy',
        summary: '',
        appId: 'login-app',
        policy: WEBHOOK_BYPASS_POLICY,
      },
      {
        kind: 'update-access-policy',
        summary: '',
        appId: 'login-app',
        policyId: 'patrick-only',
        policy: WEBHOOK_BYPASS_POLICY,
      },
    ] as const;
    for (const write of writes) {
      await expect(applyAction(client, ids, write, [loginApp()])).rejects.toBeInstanceOf(PlanError);
    }
    expect(sent).toEqual([]);
  });

  test('High: the read-back names a login app that changed, ignoring its update time', () => {
    const touched = { ...loginApp(), policies: [] };
    expect(protectedAppsChanged([loginApp()], [touched])).toEqual(['ai-hub-main (login-app)']);
    expect(protectedAppsChanged([loginApp()], [{ ...loginApp(), updated_at: 'now' }])).toEqual([]);
  });
});

describe('Cloudflare API boundary', () => {
  const respond = (status: number, result: unknown, errors: Array<unknown> = []) =>
    new Response(
      JSON.stringify({ success: status < 400, errors, result, result_info: { total_pages: 1 } }),
      { status },
    );

  const fakeCloudflare =
    (entryPointStatus: number): FetchFunction =>
    async (url) => {
      if (url.includes('/zones?name='))
        return respond(200, [{ id: 'zone-1', account: { id: 'acct-1' } }]);
      if (url.includes('/access/apps')) return respond(200, [loginApp(), webhookApp()]);
      if (entryPointStatus === 404) return respond(404, null, [{ code: 10003, message: 'none' }]);
      return respond(200, { id: 'ruleset-1', rules: [ownRule()] });
    };
  const ids = { accountId: 'acct-1', zoneId: 'zone-1' };

  test('reads a missing WAF entry point as none, and tells the apps apart', async () => {
    const live = await readLiveState(createCloudflareClient('t', fakeCloudflare(404)), ids);
    expect(live.wafRulesetId).toBeNull();
    expect(live.protectedApps.map((app) => app.id)).toEqual(['login-app']);
    expect(live.webhookApp?.id).toBe('webhook-app');
  });

  test('passes any other API failure on', async () => {
    const client = createCloudflareClient('t', async () =>
      respond(403, null, [{ code: 9109, message: 'no' }]),
    );
    await expect(readLiveState(client, ids)).rejects.toBeInstanceOf(CloudflareApiError);
  });

  test('creating the app then adds its policy to the id Cloudflare returned', async () => {
    const calls: Array<string> = [];
    const client = createCloudflareClient('t', async (url, init) => {
      calls.push(`${init.method} ${url.replace('https://api.cloudflare.com/client/v4', '')}`);
      return respond(200, { id: 'new-app' });
    });
    const [create] = planInstall({
      protectedApps: [loginApp()],
      webhookApp: null,
      wafRulesetId: 'r',
      wafRules: [ownRule()],
    });
    if (create === undefined) throw new Error('expected a create action');
    await applyAction(client, ids, create, [loginApp()]);
    expect(calls).toEqual([
      'POST /accounts/acct-1/access/apps',
      'POST /accounts/acct-1/access/apps/new-app/policies',
    ]);
  });
});
