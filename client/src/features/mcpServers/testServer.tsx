import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import * as v from 'valibot';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { McpServerView, McpTestResult } from '@shared/validation/McpServer';
import { McpServerNameSchema, McpServerUrlSchema } from '@shared/validation/McpServer';

import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { LibraryPage } from '../library/LibraryPage';
import { fakeServer, makeLibrary } from '../library/testServer';
import { McpServersPage } from './McpServersPage';

/*
 * A small in-memory hub for the MCP servers flows, on top of the Library's fake hub (agents and
 * their PUT). The network is mocked at the HTTP boundary: the routes answer as
 * shared/validation/McpServer.ts describes. The key goes in and never comes back (a view holds
 * only `hasKey`), a new url or key clears the stored Test, a Test of an unreachable server is a
 * 200 with ok false, a delete takes the server off every agent, and a refused field answers the
 * server's own message under its path.
 */

type Library = ReturnType<typeof makeLibrary>;

export const mcpServerView = (id: number, over: Partial<McpServerView> = {}): McpServerView => ({
  id,
  name: `server_${id}`,
  url: `https://mcp.example.com/${id}`,
  hasKey: true,
  auth: 'key',
  oauthClientId: null,
  oauthClientSecretHeld: false,
  oauthExpiresAt: null,
  oauthRenewable: false,
  oauthSettings: null,
  oauthConnectResult: null,
  testedAt: null,
  testResult: null,
  agentIds: [],
  ...over,
});

export const reachable: McpTestResult = {
  ok: true,
  tools: [
    { name: 'text_to_3d', description: 'Make a 3D model from a prompt' },
    { name: 'retexture', description: '' },
  ],
};

const json = (body: unknown, status = 200): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

const refusal = (path: string, message: string): Response =>
  json({ error: 'Invalid request', issues: [{ path, message }] }, 400);

interface OauthBody {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

interface CreateBody {
  name: string;
  url: string;
  apiKey?: string;
  oauth?: OauthBody;
}

/** What a view shows of how a server signs in: never the secret or the token. */
const authView = (
  apiKey: string | null | undefined,
  oauth: OauthBody | null | undefined,
  stored: Pick<McpServerView, 'auth' | 'oauthClientId'>,
): Pick<McpServerView, 'hasKey' | 'auth' | 'oauthClientId'> => {
  if (oauth !== undefined && oauth !== null) {
    return { hasKey: false, auth: 'oauth', oauthClientId: oauth.clientId };
  }
  if (typeof apiKey === 'string') {
    return { hasKey: true, auth: 'key', oauthClientId: null };
  }
  const cleared = apiKey === null && stored.auth === 'key';
  const oauthCleared = oauth === null && stored.auth === 'oauth';
  return cleared || oauthCleared
    ? { hasKey: false, auth: 'none', oauthClientId: null }
    : {
        hasKey: stored.auth === 'key',
        auth: stored.auth,
        oauthClientId: stored.oauthClientId,
      };
};

/** The first refusal the shared schemas give a name or an address, or null when both pass. */
const fieldRefusal = (body: { name?: string; url?: string }): Response | null => {
  if (body.name !== undefined) {
    const name = v.safeParse(McpServerNameSchema, body.name);
    if (!name.success) {
      return refusal('name', name.issues[0].message);
    }
  }
  if (body.url !== undefined) {
    const url = v.safeParse(McpServerUrlSchema, body.url);
    if (!url.success) {
      return refusal('url', url.issues[0].message);
    }
  }
  return null;
};

export interface FakeMcpHub {
  transport: Transport;
  readonly requests: ReturnType<typeof fakeServer>['requests'];
  readonly library: Library;
  /** The servers the hub holds. */
  servers: Array<McpServerView>;
  /** What a Test of each server answers, by id; a server not listed here is reachable. */
  readonly testAnswers: Map<number, McpTestResult>;
  /** Every key the hub was sent, so a test can look for one in what the page shows. */
  readonly keysSent: Array<string>;
}

interface PatchBody {
  name?: string;
  url?: string;
  /** A string replaces the key; null removes it. */
  apiKey?: string | null;
  /** An object replaces the OAuth settings; null clears them. */
  oauth?: OauthBody | null;
}

export const fakeMcpHub = (
  seed: ReadonlyArray<McpServerView> = [],
  library: Library = makeLibrary(),
): FakeMcpHub => {
  const base = fakeServer(library);
  const hub: FakeMcpHub = {
    transport: base.transport,
    requests: base.requests,
    library,
    servers: [...seed],
    testAnswers: new Map(),
    keysSent: [],
  };
  const withAgents = (server: McpServerView): McpServerView => ({
    ...server,
    agentIds: library.agents
      .filter((row) => row.mcpServerIds.includes(server.id))
      .map((row) => row.id),
  });
  const createServer = (create: CreateBody): Response => {
    const refused = fieldRefusal(create);
    if (refused !== null) {
      return refused;
    }
    if (hub.servers.some((server) => server.name === create.name)) {
      return json({ error: 'You already have an MCP server with that name' }, 409);
    }
    if (create.apiKey !== undefined) {
      hub.keysSent.push(create.apiKey);
    }
    const created = mcpServerView(Math.max(0, ...hub.servers.map((server) => server.id)) + 1, {
      name: create.name,
      url: create.url,
      ...authView(create.apiKey, create.oauth, { auth: 'none', oauthClientId: null }),
    });
    hub.servers.push(created);
    return json(withAgents(created), 201);
  };
  const testServer = (server: McpServerView): Response => {
    const result = hub.testAnswers.get(server.id) ?? reachable;
    server.testResult = result;
    server.testedAt = new Date().toISOString();
    return json(result);
  };
  const patchServer = (server: McpServerView, patch: PatchBody): Response => {
    const refused = fieldRefusal(patch);
    if (refused !== null) {
      return refused;
    }
    if (typeof patch.apiKey === 'string') {
      hub.keysSent.push(patch.apiKey);
    }
    // a new address or key clears the stored Test: it was about the old one
    const clearsTest =
      (patch.url !== undefined && patch.url !== server.url) ||
      patch.apiKey !== undefined ||
      patch.oauth !== undefined;
    Object.assign(server, {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.url === undefined ? {} : { url: patch.url }),
      ...(patch.apiKey === undefined && patch.oauth === undefined
        ? {}
        : authView(patch.apiKey, patch.oauth, server)),
      ...(clearsTest ? { testResult: null, testedAt: null } : {}),
    });
    return json(withAgents(server));
  };
  const deleteServer = (server: McpServerView): Response => {
    hub.servers = hub.servers.filter((held) => held.id !== server.id);
    library.agents = library.agents.map((row) => ({
      ...row,
      mcpServerIds: row.mcpServerIds.filter((serverId) => serverId !== server.id),
    }));
    return json(null, 204);
  };
  const answer = (method: string, path: string, body: unknown): Response | null => {
    if (path === '/mcp-servers') {
      if (method === 'GET') {
        return json(hub.servers.map(withAgents));
      }
      return method === 'POST' ? createServer(body as CreateBody) : null;
    }
    const match = /^\/mcp-servers\/(\d+)(\/test)?$/.exec(path);
    const server = hub.servers.find((held) => held.id === Number(match?.[1]));
    if (match === null || server === undefined) {
      return json({ error: 'No such MCP server' }, 404);
    }
    if (match[2] !== undefined) {
      return testServer(server);
    }
    if (method === 'PATCH') {
      return patchServer(server, body as PatchBody);
    }
    return method === 'DELETE' ? deleteServer(server) : null;
  };
  hub.transport = {
    openSocket: null,
    fetch: async (input, init): Promise<Response> => {
      const url = new URL(input, 'http://localhost');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      if (!path.startsWith('/mcp-servers')) {
        return base.transport.fetch(input, init);
      }
      await Promise.resolve();
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      base.requests.push({ method, path: `${path}${url.search}`, body });
      return (
        answer(method, path, body) ?? json({ error: `No fake route for ${method} ${path}` }, 404)
      );
    },
  };
  return hub;
};

/** The MCP servers page, and with `withLibrary` the Library beside it, on one query cache. */
export const McpHarness = ({
  transport,
  entry = '/settings/mcp',
  withLibrary = false,
}: {
  readonly transport: Transport;
  readonly entry?: string;
  readonly withLibrary?: boolean;
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[entry]}>
            {withLibrary ? <LibraryPage /> : null}
            <McpServersPage />
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
