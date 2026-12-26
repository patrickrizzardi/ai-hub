import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import * as v from 'valibot';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type {
  McpConnectResult,
  McpDatabaseView,
  McpOAuthDiscovered,
  McpOAuthSettings,
  McpServerView,
  McpSsh,
  McpTestResult,
} from '@shared/validation/McpServer';
import { McpServerNameSchema, McpServerUrlSchema, mcpSshUrl } from '@shared/validation/McpServer';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { LibraryPage } from '../library/LibraryPage';
import { fakeServer, makeLibrary } from '../library/testServer';
import { useMcpServersSocket } from './api/useMcpServersSocket';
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
  ssh: null,
  database: null,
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

interface SshServerRow {
  id: number;
  name: string;
  host: string;
  sshUser: string;
  [field: string]: unknown;
}

type DatabaseBody = Omit<McpDatabaseView, 'hasPassword'> & { password?: string | null };

interface CreateBody {
  name: string;
  database?: DatabaseBody;
  url?: string;
  ssh?: McpSsh;
  apiKey?: string;
  oauthSettings?: McpOAuthSettings;
}

/** What a view shows of how a server signs in: never the secret or the token. */
const authView = (
  apiKey: string | null | undefined,
  oauth: null | undefined,
  stored: Pick<McpServerView, 'auth' | 'oauthClientId'>,
): Pick<McpServerView, 'hasKey' | 'auth' | 'oauthClientId'> => {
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
const addressOf = (create: CreateBody): string => {
  if (create.ssh !== undefined) {
    return mcpSshUrl(create.ssh);
  }
  if (create.database !== undefined) {
    return `${create.database.kind}://${create.database.host}:${create.database.port}`;
  }
  return create.url ?? '';
};

const databaseViewOf = (
  body: DatabaseBody | undefined,
  stored: McpDatabaseView | null,
): McpDatabaseView | null => {
  if (body === undefined) {
    return stored;
  }
  const { password, ...configuration } = body;
  let hasPassword = stored?.hasPassword ?? false;
  if (typeof password === 'string') {
    hasPassword = true;
  } else if (password === null) {
    hasPassword = false;
  }
  return { ...configuration, hasPassword };
};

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
  /** What discovery answers by host; a host not listed finds a sign-in that registers the hub. */
  readonly discoveries: Map<string, McpOAuthDiscovered>;
  /** The owner's SSH servers (the picker's list), as `GET /servers` answers them. */
  sshServers: Array<SshServerRow>;
  hostKeyUnreadable: string | null;
  databaseRefusal: { status: 400 | 409; message: string } | null;
  readonly passwordsSent: Array<string>;
  /** What saving a place on an SSH server is refused with (status and message), or null to accept it. */
  sshRefusal: { status: 404 | 409; message: string } | null;
  /** The sentence a discovery lookup is refused with (a 502: the server could not be asked), or null. */
  discoverFailure: string | null;
  /** The refusal (message) a Connect start answers with, or null to answer an address. */
  startRefusal: string | null;
  /** The address a Connect start answers. */
  authorizeUrl: string;
  /** When an unfinished Connect expires (what the status route answers); null: none is open. */
  pendingUntil: string | null;
  /** The socket frame for a server's row, as the hub pushes it after the provider's callback. */
  readonly push: (server: McpServerView) => Promise<void>;
  /** The provider's callback finished: the server holds a sign-in (or the failure) and the row is pushed. */
  readonly callback: (
    id: number,
    result: Omit<McpConnectResult, 'at'>,
    over?: Partial<McpServerView>,
  ) => Promise<void>;
}

interface PatchBody {
  name?: string;
  database?: DatabaseBody;
  url?: string;
  /** A string replaces the key; null removes it. */
  apiKey?: string | null;
  /** Null removes the OAuth sign-in. */
  oauth?: null;
  oauthSettings?: McpOAuthSettings | null;
}

const fakeSocket = (): SocketLike => ({
  onopen: null,
  onmessage: null,
  onclose: null,
  readyState: 1,
  send: () => undefined,
  close: () => undefined,
});

/** TanStack Query tells its observers on a zero-delay timer; one more such timer runs after it. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const sshServerView = (id: number, over: Record<string, unknown>): SshServerRow => ({
  id,
  name: '',
  host: '',
  sshUser: '',
  port: 22,
  hasKey: false,
  keyFingerprint: null,
  hostKey: null,
  hostKeyConfirmedAt: null,
  hostKeyChangedAt: null,
  riskAcknowledgedAt: null,
  loginUid: null,
  loginUidCheckedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const answerSshServer = (
  hub: FakeMcpHub,
  method: string,
  path: string,
  rawBody: unknown,
): Response | null => {
  const body: Record<string, unknown> =
    typeof rawBody === 'string' ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  if (path === '/servers' && method === 'POST') {
    if (hub.sshServers.some((held) => held.name === body['name'])) {
      return json({ error: 'You already have a server with that name', code: 'nameTaken' }, 409);
    }
    const created = sshServerView(
      Math.max(0, ...hub.sshServers.map((server) => server.id)) + 1,
      body,
    );
    hub.sshServers.push(created);
    return json(created, 201);
  }
  const removal = /^\/servers\/(\d+)$/.exec(path);
  if (removal !== null && method === 'DELETE') {
    hub.sshServers = hub.sshServers.filter((held) => held.id !== Number(removal[1]));
    return new Response(null, { status: 204 });
  }
  const match = /^\/servers\/(\d+)\/(key|host-key\/confirm)$/.exec(path);
  const index = hub.sshServers.findIndex((server) => server.id === Number(match?.[1]));
  if (match === null || index === -1) {
    return null;
  }
  const held = hub.sshServers[index];
  if (held === undefined) {
    return null;
  }
  if (match[2] === 'key') {
    const keyed = { ...held, hasKey: true, keyFingerprint: 'SHA256:keyfingerprint' };
    hub.sshServers[index] = keyed;
    if (hub.hostKeyUnreadable !== null) {
      return json({
        ...keyed,
        connection: { ok: false, kind: 'unreachable', message: hub.hostKeyUnreadable },
        hostKeyOffer: null,
      });
    }
    return json({
      ...keyed,
      connection: null,
      hostKeyOffer: {
        fingerprint: 'SHA256:q3XyB0m7kR2vT8nH1pLc4sWfZ9aJdE6uGxYo5iNbM0U',
        keyType: 'ED25519',
      },
    });
  }
  const confirmed = {
    ...held,
    hostKey: 'ssh-ed25519 AAAA',
    hostKeyConfirmedAt: '2026-12-26T00:00:00.000Z',
  };
  hub.sshServers[index] = confirmed;
  return json({ ...confirmed, connection: { ok: true, uid: 1001, root: false } });
};

export const fakeMcpHub = (
  seed: ReadonlyArray<McpServerView> = [],
  library: Library = makeLibrary(),
): FakeMcpHub => {
  const base = fakeServer(library);
  const sockets: Array<SocketLike> = [];
  const hub: FakeMcpHub = {
    transport: base.transport,
    requests: base.requests,
    library,
    servers: [...seed],
    testAnswers: new Map(),
    keysSent: [],
    discoveries: new Map(),
    discoverFailure: null,
    sshServers: [],
    hostKeyUnreadable: null,
    sshRefusal: null,
    databaseRefusal: null,
    passwordsSent: [],
    startRefusal: null,
    authorizeUrl: 'https://auth.provider.example/authorize?state=abc',
    pendingUntil: null,
    push: async (server) =>
      act(async () => {
        const frame = { type: 'rowUpdated', kind: 'mcpServer', row: server };
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await settle();
      }),
    callback: async (id, result, over = {}) => {
      const server = hub.servers.find((held) => held.id === id);
      if (server === undefined) {
        throw new Error(`No server ${id}`);
      }
      Object.assign(server, over, {
        oauthConnectResult: { at: new Date().toISOString(), ...result },
      });
      hub.pendingUntil = null;
      await hub.push(server);
    },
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
    if (create.ssh !== undefined && hub.sshRefusal !== null) {
      return json({ error: hub.sshRefusal.message }, hub.sshRefusal.status);
    }
    if (create.database !== undefined && hub.databaseRefusal !== null) {
      return json({ error: hub.databaseRefusal.message }, hub.databaseRefusal.status);
    }
    if (create.database?.password !== undefined && create.database.password !== null) {
      hub.passwordsSent.push(create.database.password);
    }
    if (create.apiKey !== undefined) {
      hub.keysSent.push(create.apiKey);
    }
    const created = mcpServerView(Math.max(0, ...hub.servers.map((server) => server.id)) + 1, {
      name: create.name,
      url: addressOf(create),
      ssh: create.ssh ?? null,
      database: databaseViewOf(create.database, null),
      oauthSettings: create.oauthSettings ?? null,
      ...(create.ssh === undefined && create.database === undefined
        ? authView(create.apiKey, undefined, { auth: 'none', oauthClientId: null })
        : { hasKey: false, auth: 'none' as const, oauthClientId: null }),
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
    if (patch.database !== undefined && hub.databaseRefusal !== null) {
      return json({ error: hub.databaseRefusal.message }, hub.databaseRefusal.status);
    }
    if (typeof patch.database?.password === 'string') {
      hub.passwordsSent.push(patch.database.password);
    }
    // a new address or key clears the stored Test: it was about the old one
    const clearsTest =
      (patch.url !== undefined && patch.url !== server.url) ||
      patch.apiKey !== undefined ||
      patch.oauth !== undefined ||
      patch.database !== undefined;
    Object.assign(server, {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.database === undefined
        ? {}
        : {
            database: databaseViewOf(patch.database, server.database),
            url: addressOf({ name: server.name, database: patch.database }),
          }),
      ...(patch.url === undefined ? {} : { url: patch.url }),
      ...(patch.oauthSettings === undefined ? {} : { oauthSettings: patch.oauthSettings }),
      ...(patch.apiKey === undefined && patch.oauth === undefined
        ? {}
        : authView(patch.apiKey, patch.oauth, server)),
      ...(patch.oauth === null
        ? { oauthClientSecretHeld: false, oauthExpiresAt: null, oauthRenewable: false }
        : {}),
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
  const discover = (body: { url: string }): Response => {
    if (hub.discoverFailure !== null) {
      return json({ error: hub.discoverFailure }, 502);
    }
    const { host } = new URL(body.url);
    const found: McpOAuthDiscovered = hub.discoveries.get(host) ?? {
      found: true,
      authorizeUrl: `https://auth.${host}/authorize`,
      tokenUrl: `https://auth.${host}/token`,
      registrationSupported: true,
      scopesSupported: ['read', 'write'],
    };
    return json(found);
  };
  const oauthRoute = (method: string, server: McpServerView, rest: string): Response | null => {
    if (rest === '/oauth' && method === 'GET') {
      return json({ connected: server.auth === 'oauth', pendingUntil: hub.pendingUntil });
    }
    if (rest === '/oauth/start' && method === 'POST') {
      return hub.startRefusal === null
        ? json({ authorizeUrl: hub.authorizeUrl })
        : json({ error: hub.startRefusal }, 400);
    }
    if (rest === '/oauth/client-secret' && method === 'DELETE') {
      Object.assign(server, { oauthClientSecretHeld: false });
      return json(server);
    }
    return null;
  };
  const answer = (method: string, path: string, body: unknown): Response | null => {
    if (path === '/mcp-oauth/redirect-uri') {
      return json({ redirectUri: 'https://hub.example.com/api/v1/mcp-oauth/callback' });
    }
    if (path === '/mcp-oauth/discover') {
      return discover(body as { url: string });
    }
    if (path === '/mcp-servers') {
      if (method === 'GET') {
        return json(hub.servers.map(withAgents));
      }
      return method === 'POST' ? createServer(body as CreateBody) : null;
    }
    const match = /^\/mcp-servers\/(\d+)(\/test|\/oauth.*)?$/.exec(path);
    const server = hub.servers.find((held) => held.id === Number(match?.[1]));
    if (match === null || server === undefined) {
      return json({ error: 'No such MCP server' }, 404);
    }
    if (match[2] === '/test') {
      return testServer(server);
    }
    if (match[2] !== undefined) {
      return oauthRoute(method, server, match[2]);
    }
    if (method === 'PATCH') {
      return patchServer(server, body as PatchBody);
    }
    return method === 'DELETE' ? deleteServer(server) : null;
  };
  hub.transport = {
    openSocket: (): SocketLike => {
      const socket = fakeSocket();
      sockets.push(socket);
      return socket;
    },
    fetch: async (input, init): Promise<Response> => {
      const url = new URL(input, 'http://localhost');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      if (path === '/servers' && method === 'GET') {
        return json(hub.sshServers);
      }
      const sshAnswer = answerSshServer(hub, method, path, init?.body);
      if (sshAnswer !== null) {
        return sshAnswer;
      }
      if (!path.startsWith('/mcp-')) {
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

/** Keeps the page's list live from the socket, as the app shell does. */
const Live = (): null => {
  useMcpServersSocket();
  return null;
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
            <Live />
            {withLibrary ? <LibraryPage /> : null}
            <McpServersPage />
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
