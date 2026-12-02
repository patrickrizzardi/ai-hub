import { httpStatusCode } from 'yinzerflow';
import type { Context, RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import type {
  McpOAuthDiscovered,
  McpOAuthRedirectUri,
  McpOAuthStarted,
  McpOAuthStatus,
} from '../../../shared/validation/McpServer';
import { connectStatus, finishConnect, startConnect } from '../../modules/mcp/oauthConnect';
import { McpConnectError } from '../../modules/mcp/errors';
import { discoverOAuth } from '../../modules/mcp/oauthDiscover';
import { redirectFor } from '../../modules/mcp/oauthRedirect';
import { removeClientSecret } from '../../modules/mcp/servers';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * The browser sign-in ("Connect") of a remote MCP server (modules/mcp/oauthConnect.ts). The routes,
 * bodies and answers are written out in shared/validation/McpServer.ts. The callback is the one
 * route here with no signed-in user (publicRoutes in hooks/index.ts): the provider's redirect
 * carries no session cookie (SameSite=Strict), and the state it carries is what names the owner.
 */

const CallbackQuerySchema = v.looseObject({
  state: v.optional(v.string()),
  code: v.optional(v.string()),
  error: v.optional(v.string()),
  error_description: v.optional(v.string()),
  iss: v.optional(v.string()),
});

/*
 * The provider's redirect is form-encoded (a space is "+"). The router's own query reading decodes
 * "%xx" only, so a description read from it shows "The+user+denied"; this reads the raw
 * request-target the form way. O(n) time and memory in the query length.
 */
const formQueryOf = (ctx: Context): Record<string, string> => {
  const rawTarget = ctx.request.path;
  const queryStart = rawTarget.indexOf('?');
  if (queryStart === -1) return {};
  return Object.fromEntries(new URLSearchParams(rawTarget.slice(queryStart + 1)));
};

export const registerMcpOAuthRoutes = (api: RouteGroup): void => {
  api.get('/mcp-oauth/redirect-uri', (ctx: AuthedContext): McpOAuthRedirectUri => {
    const redirect = redirectFor(ctx.request.headers['host']);
    if (!redirect.ok) throw new McpConnectError(redirect.error, 'invalid');
    return { redirectUri: redirect.redirectUri };
  });

  api.post('/mcp-oauth/discover', async (ctx: AuthedContext): Promise<McpOAuthDiscovered> =>
    discoverOAuth(ctx.request.body ?? {}),
  );

  api.post('/mcp-servers/:id/oauth/start', async (ctx: AuthedContext): Promise<McpOAuthStarted> =>
    startConnect(
      ctx.state.userId,
      idParam(ctx),
      ctx.request.body ?? {},
      ctx.request.headers['host'],
    ),
  );

  api.get('/mcp-servers/:id/oauth', async (ctx: AuthedContext): Promise<McpOAuthStatus> =>
    connectStatus(ctx.state.userId, idParam(ctx)),
  );

  api.delete('/mcp-servers/:id/oauth/client-secret', async (ctx: AuthedContext): Promise<void> => {
    await removeClientSecret(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.get('/mcp-oauth/callback', async (ctx: Context): Promise<{ error: string } | undefined> => {
    const parsed = v.safeParse(CallbackQuerySchema, formQueryOf(ctx));
    const query = parsed.success ? parsed.output : {};
    const location = await finishConnect(
      {
        state: query.state,
        code: query.code,
        error: query.error,
        errorDescription: query.error_description,
        iss: query.iss,
      },
      ctx.request.headers['host'],
    );
    if (location === null) {
      ctx.response.setStatusCode(httpStatusCode.badRequest);
      return { error: 'This sign-in link is unknown, already used or expired. Connect again.' };
    }
    ctx.response.setStatusCode(httpStatusCode.found);
    ctx.response.addHeaders({ Location: location, 'Cache-Control': 'no-store' });
    return undefined;
  });
};
