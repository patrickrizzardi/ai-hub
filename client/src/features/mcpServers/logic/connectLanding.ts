import type { McpOAuthFailureCode } from '@shared/validation/McpServer';
import { mcpOAuthFailureCodes, mcpOAuthFailureMessages } from '@shared/validation/McpServer';

/** Where the provider's callback sent the browser: /settings/mcp?oauth=connected&server=<id>, or failed. */
export interface ConnectLanding {
  readonly ok: boolean;
  /** The server it was about; null when the hub could not tell (an unknown or expired state). */
  readonly serverId: number | null;
  readonly reason: McpOAuthFailureCode | null;
}

const failureCodeOf = (text: string | null): McpOAuthFailureCode | null =>
  mcpOAuthFailureCodes.find((code) => code === text) ?? null;

/** The callback's answer in the page's query, or null when the page was not reached through one. */
export const readLanding = (query: URLSearchParams): ConnectLanding | null => {
  const outcome = query.get('oauth');
  if (outcome !== 'connected' && outcome !== 'failed') {
    return null;
  }
  const serverText = query.get('server');
  const serverId = serverText !== null && /^\d+$/.test(serverText) ? Number(serverText) : null;
  return { ok: outcome === 'connected', serverId, reason: failureCodeOf(query.get('reason')) };
};

/** What the page-top notice says when no server's dialog can show the result. */
export const landingWords = (landing: ConnectLanding): string => {
  if (landing.ok) {
    return 'The sign-in finished and the server is connected.';
  }
  return landing.reason === null ? 'The sign-in failed.' : mcpOAuthFailureMessages[landing.reason];
};
