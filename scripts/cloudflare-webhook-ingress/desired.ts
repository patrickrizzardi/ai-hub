export const HUB_HOST = 'hub.redact.digital';
export const ZONE_NAME = 'redact.digital';
export const WEBHOOK_PATH = '/api/v1/webhooks/github';
export const WAF_RULE_DESCRIPTION =
  'AI Hub: GitHub webhook ingress (scripts/cloudflare-webhook-ingress.ts)';

export interface PublicPathOverride {
  behavior: 'public';
  path_pattern: string;
}

export interface WafSkipRule {
  action: 'skip';
  action_parameters: { phases: Array<string>; products: Array<string> };
  expression: string;
  description: string;
  enabled: true;
}

export const WEBHOOK_PUBLIC_PATH_OVERRIDE: PublicPathOverride = {
  behavior: 'public',
  path_pattern: WEBHOOK_PATH,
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
