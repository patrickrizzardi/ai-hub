import { describe, expect, test } from 'bun:test';
import { CloudflareApiError, createCloudflareClient, readLiveState } from './cloudflareApi';
import {
  HUB_HOST,
  WAF_RULE_DESCRIPTION,
  WEBHOOK_PUBLIC_PATH_OVERRIDE,
  WEBHOOK_WAF_SKIP_RULE,
} from './desired';
import {
  accessAppUpdateBody,
  accessFieldsChangedBeyondOverride,
  PlanError,
  planInstall,
  planRemoval,
} from './plan';
import type { LiveAccessApp, LiveState, LiveWafRule } from './plan';

const hubApp = (
  overrides: LiveAccessApp['destinations'][number]['overrides'] = [],
): LiveAccessApp => ({
  id: 'app-1',
  uid: 'app-1',
  aud: 'secret-audience-tag',
  name: 'ai-hub-main',
  type: 'self_hosted',
  domain: HUB_HOST,
  session_duration: '336h',
  updated_at: '2026-12-22T15:26:16Z',
  destinations: [{ type: 'public', uri: HUB_HOST, overrides }],
  policies: [{ id: 'policy-1', precedence: 1, reusable: true, name: 'Patrick only' }],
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
  hubApp: hubApp([WEBHOOK_PUBLIC_PATH_OVERRIDE]),
  wafRulesetId: 'ruleset-1',
  wafRules: [ownRule()],
});

describe('what the install opens', () => {
  test('is exactly one path on one host, POST only, and skips only three things', () => {
    expect(WEBHOOK_PUBLIC_PATH_OVERRIDE).toEqual({
      behavior: 'public',
      path_pattern: '/api/v1/webhooks/github',
    });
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
  test('on a hub with nothing opened adds the override and creates the WAF entry point', () => {
    const live: LiveState = { hubApp: hubApp(), wafRulesetId: null, wafRules: [] };
    const actions = planInstall(live);
    expect(actions.map((action) => action.kind)).toEqual([
      'update-access-app',
      'create-waf-ruleset',
    ]);
  });

  test('keeps the other WAF rules by adding to an existing entry point', () => {
    const live: LiveState = {
      hubApp: hubApp([WEBHOOK_PUBLIC_PATH_OVERRIDE]),
      wafRulesetId: 'ruleset-1',
      wafRules: [ownRule({ id: 'someone-elses', description: 'block bad bots' })],
    };
    expect(planInstall(live).map((action) => action.kind)).toEqual(['create-waf-rule']);
  });

  test('plans nothing when everything is already in place', () => {
    expect(planInstall(installedState())).toEqual([]);
  });

  test('puts a hand-widened rule back to its declared form', () => {
    const live = installedState();
    live.wafRules = [ownRule({ expression: 'http.host eq "hub.redact.digital"' })];
    expect(planInstall(live).map((action) => action.kind)).toEqual(['update-waf-rule']);
  });

  test('accepts the expression as Cloudflare reformats it', () => {
    const live = installedState();
    live.wafRules = [ownRule({ expression: WEBHOOK_WAF_SKIP_RULE.expression.slice(1, -1) })];
    expect(planInstall(live)).toEqual([]);
  });

  test('refuses when two rules carry the script description', () => {
    const live = installedState();
    live.wafRules = [ownRule(), ownRule({ id: 'rule-2' })];
    expect(() => planInstall(live)).toThrow(PlanError);
  });

  test('keeps every other override already on the host', () => {
    const live: LiveState = {
      hubApp: hubApp([{ behavior: 'public', path_pattern: '/api/v1/health' }]),
      wafRulesetId: 'ruleset-1',
      wafRules: [ownRule()],
    };
    const [action] = planInstall(live);
    const destinations = (
      action?.kind === 'update-access-app' ? action.body['destinations'] : []
    ) as Array<{
      overrides: Array<unknown>;
    }>;
    expect(destinations[0]?.overrides).toEqual([
      { behavior: 'public', path_pattern: '/api/v1/health' },
      WEBHOOK_PUBLIC_PATH_OVERRIDE,
    ]);
  });
});

describe('planRemoval', () => {
  test('removes only its override and its rule', () => {
    const live = installedState();
    live.wafRules = [ownRule(), ownRule({ id: 'someone-elses', description: 'block bad bots' })];
    const actions = planRemoval(live);
    expect(actions.map((action) => action.kind)).toEqual(['update-access-app', 'delete-waf-rule']);
    expect(actions[1]).toMatchObject({ ruleId: 'rule-1' });
    const update = actions[0];
    const destinations = (
      update?.kind === 'update-access-app' ? update.body['destinations'] : []
    ) as Array<{
      overrides: Array<unknown>;
    }>;
    expect(destinations[0]?.overrides).toEqual([]);
  });

  test('plans nothing when nothing of ours is there', () => {
    expect(planRemoval({ hubApp: hubApp(), wafRulesetId: 'ruleset-1', wafRules: [] })).toEqual([]);
  });
});

describe('accessAppUpdateBody', () => {
  test('keeps the app as it is and sends its policies as references', () => {
    const body = accessAppUpdateBody(hubApp(), [WEBHOOK_PUBLIC_PATH_OVERRIDE]);
    expect(body['name']).toBe('ai-hub-main');
    expect(body['session_duration']).toBe('336h');
    expect(body['policies']).toEqual([{ id: 'policy-1', precedence: 1 }]);
    expect(body).not.toHaveProperty('aud');
    expect(body).not.toHaveProperty('domain');
    expect(body).not.toHaveProperty('updated_at');
  });

  test('refuses an app whose policy is not reusable, since rewriting would lose it', () => {
    const app = hubApp();
    app.policies = [{ id: 'inline', reusable: false }];
    expect(() => accessAppUpdateBody(app, [])).toThrow(PlanError);
  });
});

describe('accessFieldsChangedBeyondOverride', () => {
  test('names a field that changed besides the destination overrides', () => {
    const before = hubApp();
    const after = { ...hubApp([WEBHOOK_PUBLIC_PATH_OVERRIDE]), session_duration: '24h' };
    expect(accessFieldsChangedBeyondOverride(before, after)).toEqual(['session_duration']);
  });

  test('reports nothing when only the override and the update time changed', () => {
    const after = { ...hubApp([WEBHOOK_PUBLIC_PATH_OVERRIDE]), updated_at: 'later' };
    expect(accessFieldsChangedBeyondOverride(hubApp(), after)).toEqual([]);
  });
});

describe('readLiveState', () => {
  const answers = (entryPointStatus: number) =>
    createCloudflareClient('token', async (url) => {
      const respond = (status: number, result: unknown, errors: Array<unknown> = []) =>
        new Response(
          JSON.stringify({
            success: status < 400,
            errors,
            result,
            result_info: { total_pages: 1 },
          }),
          { status },
        );
      if (url.includes('/zones?name='))
        return respond(200, [{ id: 'zone-1', account: { id: 'acct-1' } }]);
      if (url.includes('/access/apps')) return respond(200, [hubApp()]);
      if (entryPointStatus === 404)
        return respond(404, null, [{ code: 10003, message: 'not found' }]);
      return respond(200, { id: 'ruleset-1', rules: [ownRule()] });
    });

  test('reads a missing WAF entry point as none', async () => {
    const live = await readLiveState(answers(404), { accountId: 'acct-1', zoneId: 'zone-1' });
    expect(live.wafRulesetId).toBeNull();
    expect(live.hubApp.id).toBe('app-1');
  });

  test('reads the rules of an existing entry point', async () => {
    const live = await readLiveState(answers(200), { accountId: 'acct-1', zoneId: 'zone-1' });
    expect(live.wafRulesetId).toBe('ruleset-1');
    expect(live.wafRules).toHaveLength(1);
  });

  test('passes any other API failure on', async () => {
    const client = createCloudflareClient(
      'token',
      async () =>
        new Response(
          JSON.stringify({ success: false, errors: [{ code: 9109, message: 'no' }], result: null }),
          {
            status: 403,
          },
        ),
    );
    await expect(readLiveState(client, { accountId: 'a', zoneId: 'z' })).rejects.toBeInstanceOf(
      CloudflareApiError,
    );
  });
});
