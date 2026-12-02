import { isLoopbackHost } from '../../transport/sessionCookie';
import { readAllowedOrigins } from '../../transport/ws/options';

/*
 * The address a provider sends the browser back to after the owner approves a Connect, and where
 * the hub sends the browser on after that. It is the hub's own origin as the browser reached it:
 * https on any name but a loopback one (the hub behind its TLS proxy, docs/lan.md; Slack and Google
 * accept only https, or http on localhost), http on a loopback name. The Host header only chooses
 * among the hub's own origins: the result must be one of WS_ALLOWED_ORIGINS, the list of origins the
 * hub's client is served from, so a forged Host cannot make the hub name any other address.
 */

export const CALLBACK_PATH = '/api/v1/mcp-oauth/callback';
// the client's MCP servers page, where the callback sends the browser on
export const MCP_PAGE_PATH = '/settings/mcp';

export type RedirectOutcome =
  { ok: true; origin: string; redirectUri: string } | { ok: false; error: string };

export const redirectFor = (host: string | undefined): RedirectOutcome => {
  if (host === undefined || host.trim() === '') {
    return {
      ok: false,
      error: 'The request carries no Host header, so the hub cannot tell which address to register',
    };
  }
  const origin = `${isLoopbackHost(host) ? 'http' : 'https'}://${host.trim().toLowerCase()}`;
  if (!readAllowedOrigins().includes(origin)) {
    return {
      ok: false,
      error: `The hub is not set up to be reached at ${origin}: it is not in WS_ALLOWED_ORIGINS (docs/lan.md: set HUB_DOMAIN). Slack and Google accept only an https address, or http on localhost.`,
    };
  }
  return { ok: true, origin, redirectUri: `${origin}${CALLBACK_PATH}` };
};
