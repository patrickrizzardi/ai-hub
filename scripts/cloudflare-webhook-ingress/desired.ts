export const HUB_HOST = 'hub.redact.digital';
export const ZONE_NAME = 'redact.digital';
export const WEBHOOK_PATH = '/api/v1/webhooks/github';
export const ACCESS_APP_NAME = 'ai-hub-github-webhook';
const ACCESS_POLICY_NAME = 'GitHub webhook: open, the hub verifies the HMAC signature';
export const WAF_RULE_DESCRIPTION =
  'AI Hub: GitHub webhook ingress (scripts/cloudflare-webhook-ingress.ts)';

const WEBHOOK_DESTINATION_URI = `${HUB_HOST}${WEBHOOK_PATH}`;

export interface BypassPolicy {
  name: string;
  decision: 'bypass';
  include: Array<{ everyone: Record<string, never> }>;
  exclude: [];
  require: [];
}

export interface WebhookAccessApp {
  name: string;
  type: 'self_hosted';
  destinations: Array<{ type: 'public'; uri: string }>;
  session_duration: string;
  app_launcher_visible: false;
}

export interface WafSkipRule {
  action: 'skip';
  action_parameters: { phases: Array<string>; products: Array<string> };
  expression: string;
  description: string;
  enabled: true;
}

export const WEBHOOK_ACCESS_APP: WebhookAccessApp = {
  name: ACCESS_APP_NAME,
  type: 'self_hosted',
  destinations: [{ type: 'public', uri: WEBHOOK_DESTINATION_URI }],
  session_duration: '24h',
  app_launcher_visible: false,
};

export const WEBHOOK_BYPASS_POLICY: BypassPolicy = {
  name: ACCESS_POLICY_NAME,
  decision: 'bypass',
  include: [{ everyone: {} }],
  exclude: [],
  require: [],
};

export const WEBHOOK_WAF_SKIP_RULE: WafSkipRule = {
  action: 'skip',
  action_parameters: {
    phases: ['http_request_firewall_managed'],
    products: ['securityLevel', 'bic'],
  },
  expression: `(http.host eq "${HUB_HOST}" and http.request.uri.path eq "${WEBHOOK_PATH}" and http.request.method eq "POST")`,
  description: WAF_RULE_DESCRIPTION,
  enabled: true,
};
