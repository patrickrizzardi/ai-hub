import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  createMcpServer,
  deleteMcpServer,
  listMcpServers,
  testMcpServer,
  updateMcpServer,
} from '../../modules/mcp/servers';
import { measureRemoteMcpTokens } from '../../modules/claude/tokenMeter';
import type { McpServerView, McpTestResult } from '../../../shared/validation/McpServer';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /mcp-servers: the caller's remote MCP servers (modules/mcp/servers.ts). The routes, bodies and
 * answers are written out in shared/validation/McpServer.ts. The API key goes in and never comes
 * back out. Every write answers with the full view; another user's server is a 404.
 */
export const registerMcpServerRoutes = (api: RouteGroup): void => {
  api.get('/mcp-servers', async (ctx: AuthedContext): Promise<Array<McpServerView>> =>
    listMcpServers(ctx.state.userId),
  );

  api.post('/mcp-servers', async (ctx: AuthedContext): Promise<McpServerView> => {
    const server = await createMcpServer(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return server;
  });

  api.patch('/mcp-servers/:id', async (ctx: AuthedContext): Promise<McpServerView> =>
    updateMcpServer(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/mcp-servers/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteMcpServer(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/mcp-servers/:id/test', async (ctx: AuthedContext): Promise<McpTestResult> =>
    testMcpServer(ctx.state.userId, idParam(ctx), measureRemoteMcpTokens),
  );
};
