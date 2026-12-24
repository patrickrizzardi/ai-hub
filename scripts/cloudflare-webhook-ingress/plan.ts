import { isDeepStrictEqual } from 'node:util';
import {
  HUB_HOST,
  WAF_RULE_DESCRIPTION,
  WEBHOOK_PUBLIC_PATH_OVERRIDE,
  WEBHOOK_WAF_SKIP_RULE,
} from './desired';
import type { PublicPathOverride, WafSkipRule } from './desired';

interface AccessDestination {
  type?: string;
  uri?: string;
  overrides?: Array<PublicPathOverride>;
  [field: string]: unknown;
}

interface AccessPolicyReference {
  id: string;
  precedence?: number;
  reusable?: boolean;
  [field: string]: unknown;
}

export interface LiveAccessApp {
  id: string;
  name: string;
  destinations: Array<AccessDestination>;
  policies: Array<AccessPolicyReference>;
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
  hubApp: LiveAccessApp;
  wafRulesetId: string | null;
  wafRules: Array<LiveWafRule>;
}

export type AccessAppBody = Record<string, unknown>;

export type Action =
  | { kind: 'update-access-app'; appId: string; summary: string; body: AccessAppBody }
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

const READ_ONLY_APP_FIELDS = ['id', 'uid', 'aud', 'created_at', 'updated_at'];
const DERIVED_FROM_DESTINATIONS_FIELDS = ['domain', 'self_hosted_domains'];

export class PlanError extends Error {}

const findHubDestination = (app: LiveAccessApp): AccessDestination => {
  const destination = app.destinations.find(
    (candidate) => candidate.type === 'public' && candidate.uri === HUB_HOST,
  );
  if (destination === undefined) {
    throw new PlanError(`Access app ${app.name} has no public destination exactly ${HUB_HOST}`);
  }
  return destination;
};

export const accessAppUpdateBody = (
  app: LiveAccessApp,
  overridesOfHubDestination: Array<PublicPathOverride>,
): AccessAppBody => {
  const body: AccessAppBody = {};
  for (const [field, value] of Object.entries(app)) {
    if (
      !READ_ONLY_APP_FIELDS.includes(field) &&
      !DERIVED_FROM_DESTINATIONS_FIELDS.includes(field)
    ) {
      body[field] = value;
    }
  }
  const inlinePolicy = app.policies.find((policy) => policy.reusable !== true);
  if (inlinePolicy !== undefined) {
    throw new PlanError(
      `Access app ${app.name} has a policy that is not reusable (${inlinePolicy.id}); this script rewrites the app with its policies as references and would lose it`,
    );
  }
  body['policies'] = app.policies.map((policy) => ({
    id: policy.id,
    precedence: policy.precedence,
  }));
  const hubDestination = findHubDestination(app);
  body['destinations'] = app.destinations.map((destination) =>
    destination === hubDestination
      ? { ...destination, overrides: overridesOfHubDestination }
      : destination,
  );
  return body;
};

const sameOverride = (left: PublicPathOverride, right: PublicPathOverride): boolean =>
  left.path_pattern === right.path_pattern;

const normalisedExpression = (expression: string): string => expression.replace(/[\s()]/g, '');

const wafRuleMatchesDesired = (live: LiveWafRule, desired: WafSkipRule): boolean =>
  live.action === desired.action &&
  live.enabled !== false &&
  normalisedExpression(live.expression) === normalisedExpression(desired.expression) &&
  isDeepStrictEqual(live.action_parameters, desired.action_parameters);

const ownWafRules = (live: LiveState): Array<LiveWafRule> =>
  live.wafRules.filter((rule) => rule.description === WAF_RULE_DESCRIPTION);

const singleOwnWafRule = (live: LiveState): LiveWafRule | null => {
  const own = ownWafRules(live);
  if (own.length > 1) {
    throw new PlanError(
      `${own.length} WAF rules carry the description "${WAF_RULE_DESCRIPTION}"; remove the extra ones by hand so this script owns exactly one`,
    );
  }
  return own[0] ?? null;
};

export const planInstall = (live: LiveState): Array<Action> => {
  const actions: Array<Action> = [];
  const destination = findHubDestination(live.hubApp);
  const currentOverrides = destination.overrides ?? [];
  if (!currentOverrides.some((entry) => sameOverride(entry, WEBHOOK_PUBLIC_PATH_OVERRIDE))) {
    actions.push({
      kind: 'update-access-app',
      appId: live.hubApp.id,
      summary: `Access app ${live.hubApp.name}: add public path override ${WEBHOOK_PUBLIC_PATH_OVERRIDE.path_pattern} on ${HUB_HOST}`,
      body: accessAppUpdateBody(live.hubApp, [...currentOverrides, WEBHOOK_PUBLIC_PATH_OVERRIDE]),
    });
  }
  const ownRule = singleOwnWafRule(live);
  if (live.wafRulesetId === null) {
    actions.push({
      kind: 'create-waf-ruleset',
      summary: 'WAF custom rules: create the zone entry point with the skip rule',
      rule: WEBHOOK_WAF_SKIP_RULE,
    });
  } else if (ownRule === null) {
    actions.push({
      kind: 'create-waf-rule',
      summary: 'WAF custom rules: add the skip rule',
      rulesetId: live.wafRulesetId,
      rule: WEBHOOK_WAF_SKIP_RULE,
    });
  } else if (!wafRuleMatchesDesired(ownRule, WEBHOOK_WAF_SKIP_RULE)) {
    actions.push({
      kind: 'update-waf-rule',
      summary: `WAF custom rules: restore the skip rule ${ownRule.id} to its declared form`,
      rulesetId: live.wafRulesetId,
      ruleId: ownRule.id,
      rule: WEBHOOK_WAF_SKIP_RULE,
    });
  }
  return actions;
};

export const planRemoval = (live: LiveState): Array<Action> => {
  const actions: Array<Action> = [];
  const destination = findHubDestination(live.hubApp);
  const currentOverrides = destination.overrides ?? [];
  const remainingOverrides = currentOverrides.filter(
    (entry) => !sameOverride(entry, WEBHOOK_PUBLIC_PATH_OVERRIDE),
  );
  if (remainingOverrides.length !== currentOverrides.length) {
    actions.push({
      kind: 'update-access-app',
      appId: live.hubApp.id,
      summary: `Access app ${live.hubApp.name}: remove public path override ${WEBHOOK_PUBLIC_PATH_OVERRIDE.path_pattern} from ${HUB_HOST}`,
      body: accessAppUpdateBody(live.hubApp, remainingOverrides),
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

export const accessFieldsChangedBeyondOverride = (
  before: LiveAccessApp,
  after: LiveAccessApp,
): Array<string> => {
  const ignored = [...READ_ONLY_APP_FIELDS, 'destinations'];
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = [...fields].filter(
    (field) => !ignored.includes(field) && !isDeepStrictEqual(before[field], after[field]),
  );
  const otherDestinationsBefore = before.destinations.filter(
    (destination) => destination.uri !== HUB_HOST,
  );
  const otherDestinationsAfter = after.destinations.filter(
    (destination) => destination.uri !== HUB_HOST,
  );
  if (!isDeepStrictEqual(otherDestinationsBefore, otherDestinationsAfter)) {
    changed.push('destinations (other than the hub host)');
  }
  return changed;
};
