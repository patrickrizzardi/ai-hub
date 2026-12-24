import { isDeepStrictEqual } from 'node:util';
import {
  ACCESS_APP_NAME,
  HUB_HOST,
  WAF_RULE_DESCRIPTION,
  WEBHOOK_ACCESS_APP,
  WEBHOOK_BYPASS_POLICY,
  WEBHOOK_WAF_SKIP_RULE,
} from './desired';
import type { BypassPolicy, WafSkipRule, WebhookAccessApp } from './desired';

interface AccessDestination {
  type?: string;
  uri?: string;
  [field: string]: unknown;
}

interface LiveAccessPolicy {
  id: string;
  name?: string;
  decision?: string;
  include?: unknown;
  exclude?: unknown;
  require?: unknown;
  [field: string]: unknown;
}

export interface LiveAccessApp {
  id: string;
  name: string;
  destinations: Array<AccessDestination>;
  policies: Array<LiveAccessPolicy>;
  [field: string]: unknown;
}

export interface LiveWafRule {
  id: string;
  description?: string;
  action: string;
  action_parameters?: unknown;
  expression: string;
  enabled?: boolean;
  [field: string]: unknown;
}

export interface LiveState {
  protectedApps: Array<LiveAccessApp>;
  webhookApp: LiveAccessApp | null;
  wafRulesetId: string | null;
  wafRules: Array<LiveWafRule>;
}

export type Action =
  | { kind: 'create-access-app'; summary: string; app: WebhookAccessApp; policy: BypassPolicy }
  | { kind: 'delete-access-app'; summary: string; appId: string }
  | { kind: 'create-access-policy'; summary: string; appId: string; policy: BypassPolicy }
  | {
      kind: 'update-access-policy';
      summary: string;
      appId: string;
      policyId: string;
      policy: BypassPolicy;
    }
  | { kind: 'create-waf-ruleset'; summary: string; rule: WafSkipRule }
  | { kind: 'create-waf-rule'; summary: string; rulesetId: string; rule: WafSkipRule }
  | {
      kind: 'update-waf-rule';
      summary: string;
      rulesetId: string;
      ruleId: string;
      rule: WafSkipRule;
    }
  | { kind: 'delete-waf-rule'; summary: string; rulesetId: string; ruleId: string };

export class PlanError extends Error {}

const isHostWideApp = (app: LiveAccessApp): boolean =>
  app.destinations.some(
    (destination) => destination.type === 'public' && destination.uri === HUB_HOST,
  );

export const classifyApps = (
  apps: Array<LiveAccessApp>,
): { protectedApps: Array<LiveAccessApp>; webhookApp: LiveAccessApp | null } => {
  const named = apps.filter((app) => app.name === ACCESS_APP_NAME);
  if (named.length > 1) {
    throw new PlanError(
      `${named.length} Access apps are named ${ACCESS_APP_NAME}; delete the extra ones by hand so this script owns exactly one`,
    );
  }
  const [webhookApp = null] = named;
  if (webhookApp !== null && isHostWideApp(webhookApp)) {
    throw new PlanError(
      `the Access app named ${ACCESS_APP_NAME} covers all of ${HUB_HOST}; it is the login app, so this script will not touch it`,
    );
  }
  return {
    protectedApps: apps.filter((app) => isHostWideApp(app)),
    webhookApp,
  };
};

const destinationsMatch = (app: LiveAccessApp): boolean =>
  isDeepStrictEqual(
    app.destinations.map(({ type, uri }) => ({ type, uri })),
    WEBHOOK_ACCESS_APP.destinations,
  );

const ownPolicy = (app: LiveAccessApp): LiveAccessPolicy | undefined =>
  app.policies.find((policy) => policy.name === WEBHOOK_BYPASS_POLICY.name);

const policyMatches = (policy: LiveAccessPolicy): boolean =>
  policy.decision === WEBHOOK_BYPASS_POLICY.decision &&
  isDeepStrictEqual(policy.include, WEBHOOK_BYPASS_POLICY.include) &&
  isDeepStrictEqual(policy.exclude, WEBHOOK_BYPASS_POLICY.exclude) &&
  isDeepStrictEqual(policy.require, WEBHOOK_BYPASS_POLICY.require);

const normalisedExpression = (expression: string): string => expression.replace(/[\s()]/g, '');

const wafRuleMatchesDesired = (live: LiveWafRule, desired: WafSkipRule): boolean =>
  live.action === desired.action &&
  live.enabled !== false &&
  normalisedExpression(live.expression) === normalisedExpression(desired.expression) &&
  isDeepStrictEqual(live.action_parameters, desired.action_parameters);

const singleOwnWafRule = (live: LiveState): LiveWafRule | null => {
  const own = live.wafRules.filter((rule) => rule.description === WAF_RULE_DESCRIPTION);
  if (own.length > 1) {
    throw new PlanError(
      `${own.length} WAF rules carry the description "${WAF_RULE_DESCRIPTION}"; remove the extra ones by hand so this script owns exactly one`,
    );
  }
  return own[0] ?? null;
};

const createWebhookApp = (): Action => ({
  kind: 'create-access-app',
  summary: `Access: create app ${ACCESS_APP_NAME} for ${WEBHOOK_ACCESS_APP.destinations[0]?.uri} with one Bypass policy`,
  app: WEBHOOK_ACCESS_APP,
  policy: WEBHOOK_BYPASS_POLICY,
});

const planAccessInstall = (webhookApp: LiveAccessApp | null): Array<Action> => {
  if (webhookApp === null) return [createWebhookApp()];
  if (!destinationsMatch(webhookApp)) {
    return [
      {
        kind: 'delete-access-app',
        summary: `Access: delete app ${ACCESS_APP_NAME} (${webhookApp.id}), its destination drifted from the declared path`,
        appId: webhookApp.id,
      },
      createWebhookApp(),
    ];
  }
  const policy = ownPolicy(webhookApp);
  if (policy === undefined) {
    return [
      {
        kind: 'create-access-policy',
        summary: `Access: add the Bypass policy to app ${ACCESS_APP_NAME}`,
        appId: webhookApp.id,
        policy: WEBHOOK_BYPASS_POLICY,
      },
    ];
  }
  if (!policyMatches(policy)) {
    return [
      {
        kind: 'update-access-policy',
        summary: `Access: restore the policy ${policy.id} of app ${ACCESS_APP_NAME} to its declared form`,
        appId: webhookApp.id,
        policyId: policy.id,
        policy: WEBHOOK_BYPASS_POLICY,
      },
    ];
  }
  return [];
};

const planWafInstall = (live: LiveState): Array<Action> => {
  const ownRule = singleOwnWafRule(live);
  if (live.wafRulesetId === null) {
    return [
      {
        kind: 'create-waf-ruleset',
        summary: 'WAF custom rules: create the zone entry point with the skip rule',
        rule: WEBHOOK_WAF_SKIP_RULE,
      },
    ];
  }
  if (ownRule === null) {
    return [
      {
        kind: 'create-waf-rule',
        summary: 'WAF custom rules: add the skip rule',
        rulesetId: live.wafRulesetId,
        rule: WEBHOOK_WAF_SKIP_RULE,
      },
    ];
  }
  if (!wafRuleMatchesDesired(ownRule, WEBHOOK_WAF_SKIP_RULE)) {
    return [
      {
        kind: 'update-waf-rule',
        summary: `WAF custom rules: restore the skip rule ${ownRule.id} to its declared form`,
        rulesetId: live.wafRulesetId,
        ruleId: ownRule.id,
        rule: WEBHOOK_WAF_SKIP_RULE,
      },
    ];
  }
  return [];
};

export const planInstall = (live: LiveState): Array<Action> => [
  ...planAccessInstall(live.webhookApp),
  ...planWafInstall(live),
];

export const planRemoval = (live: LiveState): Array<Action> => {
  const actions: Array<Action> = [];
  if (live.webhookApp !== null) {
    actions.push({
      kind: 'delete-access-app',
      summary: `Access: delete app ${ACCESS_APP_NAME} (${live.webhookApp.id})`,
      appId: live.webhookApp.id,
    });
  }
  const ownRule = singleOwnWafRule(live);
  if (ownRule !== null && live.wafRulesetId !== null) {
    actions.push({
      kind: 'delete-waf-rule',
      summary: `WAF custom rules: delete the skip rule ${ownRule.id}`,
      rulesetId: live.wafRulesetId,
      ruleId: ownRule.id,
    });
  }
  return actions;
};

const withoutUpdateTime = (app: LiveAccessApp): Record<string, unknown> => {
  const { updated_at: _updatedAt, ...rest } = app;
  return rest;
};

export const protectedAppsChanged = (
  before: Array<LiveAccessApp>,
  after: Array<LiveAccessApp>,
): Array<string> =>
  before
    .filter((beforeApp) => {
      const afterApp = after.find((candidate) => candidate.id === beforeApp.id);
      return (
        afterApp === undefined ||
        !isDeepStrictEqual(withoutUpdateTime(beforeApp), withoutUpdateTime(afterApp))
      );
    })
    .map((app) => `${app.name} (${app.id})`);
