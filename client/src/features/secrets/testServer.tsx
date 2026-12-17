import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import * as v from 'valibot';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { AccountView } from '@shared/validation/Account';
import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  SecretEventView,
  SecretImportResult,
  SecretView,
  secretTestResults,
} from '@shared/validation/Secret';
import { EnvNameSchema } from '@shared/validation/Secret';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { Project } from '../library/api/types';
import { fakeServer, makeLibrary } from '../library/testServer';
import type { AttachmentsSeed } from '../services/attachmentsHub';
import { attachmentsHub } from '../services/attachmentsHub';
import type { SessionView } from '../sessions/api/types';
import { sessionsReadFake } from '../sessions/sessionsReadFake';
import { SettingsLayout } from '../settings/SettingsLayout';
import { useSecretsSocket } from './api/useSecretsSocket';
import { SecretsPage } from './SecretsPage';

/*
 * A small in-memory hub for the secrets flows. The network is mocked at the HTTP boundary (the
 * injected fetch): `secretsHub` answers the routes of server/transport/http/secrets.ts and
 * accounts.ts the way they answer (a value goes in and never comes back; a write answers the whole
 * view; a delete something uses is a 409 with its reasons), and moves the projects an account
 * change moves in the library's project list it is given. The Projects and Sessions harnesses add
 * it to their own fake hubs.
 */

const stamp = '2026-10-01T09:00:00.000Z';
const fresh = (): string => new Date().toISOString();

export const secretView = (id: number, over: Partial<SecretView> = {}): SecretView => ({
  id,
  kind: 'project',
  name: `Secret ${id}`,
  projectId: 1,
  envName: `SECRET_${id}`,
  multiline: false,
  plain: false,
  value: null,
  status: 'saved',
  expiresAt: null,
  expiresInDays: null,
  lastUsedAt: null,
  testedAt: null,
  testResult: null,
  usedBy: [],
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

/** A Claude account's token, as its account carries it and GET /secrets lists it. */
export const modelToken = (id: number, name: string, over: Partial<SecretView> = {}): SecretView =>
  secretView(id, { kind: 'model', name, projectId: null, envName: null, ...over });

export const accountView = (
  id: number,
  name: string,
  over: Partial<Omit<AccountView, 'projectIds'>> = {},
): AccountView => ({
  id,
  name,
  isDefault: false,
  status: 'ready',
  token: modelToken(900 + id, name),
  projectIds: [],
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

export interface SecretsSeed {
  readonly accounts?: ReadonlyArray<AccountView>;
  /** Project and git secrets; the accounts' tokens are listed beside them on their own. */
  readonly secrets?: ReadonlyArray<SecretView>;
  readonly events?: ReadonlyArray<SecretEventView>;
  readonly sessions?: ReadonlyArray<SessionView>;
  /**
   * What the hub holds sealed for a secret, by id. A view shows it only while the secret is plain,
   * so a secret flipped to plain shows the value it had.
   */
  readonly values?: Readonly<Record<number, string>>;
  /** Variables an import is refused for, with the hub's reason. */
  readonly importRefusals?: Readonly<Record<string, string>>;
  /** The service attachments the hub holds, and the projects' names they are made under. */
  readonly services?: AttachmentsSeed;
}

export interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface SecretsHub {
  /** Answers one request, or undefined for a route that is not the hub's secrets. */
  readonly route: (method: string, url: URL, body: unknown) => Response | undefined;
  readonly requests: Array<Sent>;
  readonly sent: (method: string, path: string) => Array<unknown>;
  /** The next DELETE of this path is refused with 409 and these reasons. */
  readonly refuseDelete: (path: string, reasons: ReadonlyArray<string>) => void;
  /** The service attachments as the hub holds them now. */
  readonly attachments: () => ReadonlyArray<AttachmentView>;
  /** What the next Test of any token answers. */
  readonly nextTest: (result: (typeof secretTestResults)[number]) => void;
  /** The next `method path` request is answered with this status and JSON body instead. */
  readonly failNext: (method: string, path: string, status: number, body: unknown) => void;
}

const json = (body: unknown, status = 200): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

const daysTo = (iso: string | null): number | null =>
  iso === null ? null : Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000);

interface ImportItemBody {
  readonly envName: string;
  readonly value: string;
  readonly policy: 'create' | 'replace';
  readonly name?: string;
  readonly plain?: boolean;
}

/**
 * The values a hub holds sealed, by secret id: `present` gives a view the value only while its
 * secret is plain, as the hub's views do.
 */
const sealedValues = (
  secrets: ReadonlyArray<SecretView>,
  held: Readonly<Record<number, string>> = {},
): {
  readonly seal: (id: number, value: string) => void;
  readonly present: (secret: SecretView) => SecretView;
} => {
  const values = new Map<number, string>(
    Object.entries(held).map(([id, value]) => [Number(id), value]),
  );
  for (const secret of secrets) {
    if (secret.value !== null) {
      values.set(secret.id, secret.value);
    }
  }
  return {
    seal: (id, value) => {
      values.set(id, value);
    },
    present: (secret) => ({
      ...secret,
      value: secret.plain ? (values.get(secret.id) ?? null) : null,
    }),
  };
};

/** PUT /projects/:id/account: the project follows the default (null) or runs on one account. */
const projectRoute = (
  library: { projects: Array<Project> },
  method: string,
  path: string,
  body: unknown,
): Response | undefined => {
  const match = /^\/projects\/(\d+)\/account$/.exec(path);
  if (method !== 'PUT' || match === null) {
    return undefined;
  }
  const { accountId } = body as { accountId: number | null };
  const index = library.projects.findIndex((project) => project.id === Number(match[1]));
  const held = library.projects[index];
  if (held === undefined) {
    return json({ error: 'No such project' }, 404);
  }
  const moved = { ...held, accountId, updatedAt: fresh() };
  library.projects[index] = moved;
  return json({ ...moved, userId: 1 });
};

/** The answers of the secrets and accounts routes, over `library`'s projects. */
export const secretsHub = (
  library: { projects: Array<Project> },
  seed: SecretsSeed = {},
): SecretsHub => {
  const services = attachmentsHub(seed.services);
  let accounts = (seed.accounts ?? []).map((account) => ({ ...account }));
  let secrets = [...(seed.secrets ?? [])];
  const events = [...(seed.events ?? [])];
  const sessions = seed.sessions ?? [];
  const requests: Array<Sent> = [];
  const refusals = new Map<string, ReadonlyArray<string>>();
  const failures: Array<{ method: string; path: string; status: number; body: unknown }> = [];
  let testResult: (typeof secretTestResults)[number] = 'accepted';
  let nextId = 5_000;
  const { seal, present } = sealedValues(secrets, seed.values);

  /** An account as the hub answers it: its projects read from the projects list. */
  const viewOf = (account: AccountView): AccountView => ({
    ...account,
    status: account.token === null ? 'needsToken' : 'ready',
    projectIds: library.projects
      .filter((project) => project.accountId === account.id)
      .map((project) => project.id),
  });
  const every = (): Array<SecretView> => [
    ...accounts.flatMap((account) => (account.token === null ? [] : [account.token])),
    ...secrets.map(present),
  ];
  const tested = (token: SecretView): SecretView => ({ ...token, testResult, testedAt: fresh() });

  const putAccount = (next: AccountView): Response => {
    accounts = accounts.map((held) => (held.id === next.id ? next : held));
    return json(viewOf(next));
  };

  const createAccount = (body: unknown): Response => {
    const input = body as { name: string; token?: string; makeDefault: boolean };
    nextId += 2;
    const first = accounts.length === 0;
    if (first || input.makeDefault) {
      accounts = accounts.map((held) => ({ ...held, isDefault: false }));
    }
    const created = accountView(nextId, input.name, {
      isDefault: first || input.makeDefault,
      token:
        input.token === undefined
          ? null
          : modelToken(nextId + 1, input.name, { createdAt: fresh(), updatedAt: fresh() }),
      createdAt: fresh(),
      updatedAt: fresh(),
    });
    accounts.push(created);
    return json(viewOf(created), 201);
  };

  /** A PATCH: the projects it lists move onto the account, the ones it drops follow the default. */
  const patchAccount = (account: AccountView, body: unknown): Response => {
    const patch = body as {
      name?: string;
      makeDefault?: true;
      projectIds?: Array<number>;
      token?: string;
    };
    const ids = patch.projectIds;
    if (ids !== undefined) {
      library.projects = library.projects.map((project) => {
        if (ids.includes(project.id)) {
          return { ...project, accountId: account.id };
        }
        return project.accountId === account.id ? { ...project, accountId: null } : project;
      });
    }
    if (patch.makeDefault === true) {
      accounts = accounts.map((held) => ({ ...held, isDefault: false }));
    }
    const name = patch.name ?? account.name;
    const kept = account.token === null ? null : { ...account.token, name };
    const saved = { createdAt: fresh(), updatedAt: fresh() };
    nextId += 1;
    const token = patch.token === undefined ? kept : modelToken(kept?.id ?? nextId, name, saved);
    return putAccount({
      ...account,
      name,
      isDefault: account.isDefault || patch.makeDefault === true,
      token,
      updatedAt: fresh(),
    });
  };

  const deleteAccount = (account: AccountView, path: string): Response => {
    const reasons = refusals.get(path);
    if (reasons !== undefined) {
      return json({ error: `${account.name} can't be deleted`, reasons }, 409);
    }
    accounts = accounts.filter((held) => held.id !== account.id);
    return json(null, 204);
  };

  /** /accounts/:id, its /token and its /test. */
  const oneAccount = (
    method: string,
    path: string,
    account: AccountView,
    body: unknown,
  ): Response | undefined => {
    const tail = path.replace(/^\/accounts\/\d+/, '');
    const { token } = account;
    if (method === 'DELETE' && tail === '/token') {
      return token === null
        ? json({ error: `${account.name} has no token`, reasons: ['It has no token.'] }, 409)
        : putAccount({ ...account, token: null, updatedAt: fresh() });
    }
    if (method === 'POST' && tail === '/test') {
      return token === null
        ? json({ error: `${account.name} has no token to test.` }, 409)
        : putAccount({ ...account, token: tested(token) });
    }
    if (tail !== '') {
      return undefined;
    }
    if (method === 'DELETE') {
      return deleteAccount(account, path);
    }
    return method === 'PATCH' ? patchAccount(account, body) : undefined;
  };

  const accountRoute = (method: string, path: string, body: unknown): Response | undefined => {
    // the page's Server access group reads the user's servers; these screens' tests have none
    if (path === '/servers' && method === 'GET') {
      return json([]);
    }
    if (path === '/accounts') {
      if (method === 'GET') {
        return json(accounts.map(viewOf));
      }
      return method === 'POST' ? createAccount(body) : undefined;
    }
    const match = /^\/accounts\/(\d+)(\/token|\/test)?$/.exec(path);
    const account = accounts.find((held) => held.id === Number(match?.[1]));
    return match === null || account === undefined
      ? undefined
      : oneAccount(method, path, account, body);
  };

  const createSecret = (body: unknown): Response => {
    const input = body as {
      kind: 'git' | 'project';
      projectId?: number;
      envName?: string;
      name?: string;
      value: string;
      expiresAt: string | null;
      plain?: boolean;
    };
    nextId += 1;
    const created = secretView(nextId, {
      kind: input.kind,
      name: input.kind === 'git' ? 'GitHub token' : (input.name ?? ''),
      projectId: input.projectId ?? null,
      envName: input.envName ?? null,
      multiline: input.value.includes('\n'),
      plain: input.plain ?? false,
      expiresAt: input.expiresAt,
      expiresInDays: daysTo(input.expiresAt),
      createdAt: fresh(),
      updatedAt: fresh(),
    });
    secrets.push(created);
    seal(created.id, input.value);
    return json(present(created), 201);
  };

  /** One import item judged on its own, as the hub judges it. */
  const importOne = (projectId: number, item: ImportItemBody): SecretImportResult => {
    const refused = seed.importRefusals?.[item.envName];
    if (refused !== undefined) {
      return { envName: item.envName, status: 'rejected', reason: refused };
    }
    const named = v.safeParse(EnvNameSchema, item.envName);
    if (!named.success) {
      return { envName: item.envName, status: 'rejected', reason: named.issues[0].message };
    }
    const held = secrets.find(
      (secret) => secret.projectId === projectId && secret.envName === item.envName,
    );
    if (item.policy === 'replace' && held !== undefined) {
      const replaced = { ...held, plain: item.plain ?? held.plain, updatedAt: fresh() };
      secrets = secrets.map((secret) => (secret.id === held.id ? replaced : secret));
      seal(held.id, item.value);
      return { envName: item.envName, status: 'replaced', secret: present(replaced) };
    }
    if (held !== undefined) {
      return { envName: item.envName, status: 'rejected', reason: 'This project already has it' };
    }
    nextId += 1;
    const created = secretView(nextId, {
      projectId,
      envName: item.envName,
      name: item.name ?? item.envName,
      plain: item.plain ?? false,
      createdAt: fresh(),
      updatedAt: fresh(),
    });
    secrets.push(created);
    seal(created.id, item.value);
    return { envName: item.envName, status: 'created', secret: present(created) };
  };

  const patchSecret = (secret: SecretView, body: unknown): Response => {
    const patch = body as {
      name?: string;
      value?: string;
      expiresAt?: string | null;
      plain?: boolean;
    };
    if (patch.value !== undefined) {
      seal(secret.id, patch.value);
    }
    const next: SecretView = {
      ...secret,
      ...(patch.plain === undefined ? {} : { plain: patch.plain }),
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.value === undefined
        ? {}
        : { multiline: patch.value.includes('\n'), testResult: null, testedAt: null }),
      ...(patch.expiresAt === undefined
        ? {}
        : { expiresAt: patch.expiresAt, expiresInDays: daysTo(patch.expiresAt) }),
      updatedAt: fresh(),
    };
    secrets = secrets.map((held) => (held.id === secret.id ? next : held));
    return json(present(next));
  };

  /** /secrets/:id and its /test. */
  const oneSecret = (method: string, path: string, body: unknown): Response | undefined => {
    const match = /^\/secrets\/(\d+)(\/test)?$/.exec(path);
    const secret = secrets.find((held) => held.id === Number(match?.[1]));
    if (match === null || secret === undefined) {
      return undefined;
    }
    if (method === 'POST' && match[2] === '/test') {
      const next = tested(secret);
      secrets = secrets.map((held) => (held.id === secret.id ? next : held));
      return json(next);
    }
    if (method === 'DELETE') {
      const reasons = refusals.get(path);
      if (reasons !== undefined) {
        return json({ error: `${secret.name} is in use: ${reasons.join(' ')}`, reasons }, 409);
      }
      secrets = secrets.filter((held) => held.id !== secret.id);
      return json(null, 204);
    }
    return method === 'PATCH' ? patchSecret(secret, body) : undefined;
  };

  const secretRoute = (method: string, url: URL, body: unknown): Response | undefined => {
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const route = `${method} ${path}`;
    if (route === 'GET /secrets') {
      return json(every());
    }
    if (route === 'GET /secrets/events') {
      const projectId = url.searchParams.get('projectId');
      const shown = events.filter(
        (event) => projectId === null || event.projectId === Number(projectId),
      );
      return json({ events: shown, nextBefore: null });
    }
    if (route === 'POST /secrets') {
      return createSecret(body);
    }
    if (route === 'POST /secrets/import') {
      const input = body as { projectId: number; items: Array<ImportItemBody> };
      return json({ results: input.items.map((item) => importOne(input.projectId, item)) });
    }
    return oneSecret(method, path, body);
  };

  return {
    requests,
    sent: (method, path) =>
      requests
        .filter((request) => request.method === method && request.path === path)
        .map((request) => request.body),
    refuseDelete: (path, reasons) => {
      refusals.set(path, reasons);
    },
    attachments: services.attachments,
    nextTest: (result) => {
      testResult = result;
    },
    failNext: (method, path, status, body) => {
      failures.push({ method, path, status, body });
    },
    route: (method, url, body) => {
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const failure = failures.findIndex((held) => held.method === method && held.path === path);
      if (failure !== -1) {
        const [failed] = failures.splice(failure, 1);
        requests.push({ method, path, body });
        return json(failed?.body, failed?.status);
      }
      const answer =
        accountRoute(method, path, body) ??
        secretRoute(method, url, body) ??
        projectRoute(library, method, path, body) ??
        services.route(method, url, body) ??
        (method === 'GET' && path === '/sessions'
          ? json(sessionsReadFake(sessions, url.searchParams))
          : undefined);
      if (answer !== undefined) {
        requests.push({ method, path, body });
      }
      return answer;
    },
  };
};

export interface SecretsServer extends SecretsHub {
  readonly transport: Transport;
  readonly library: ReturnType<typeof makeLibrary>;
  /**
   * Holds the answer to the next `method path`: the hub acts on it at once, but the client gets the
   * answer only when the returned function is called.
   */
  readonly holdNext: (method: string, path: string) => () => void;
  /** Delivers one "row updated" frame to every open socket, as the hub's socket does. */
  readonly push: (frame: unknown) => Promise<void>;
}

/** TanStack Query tells its observers on a zero-delay timer; one more such timer runs after it. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** The secrets hub in front of the Library's fake hub, which answers the projects and the rest. */
export const fakeSecretsServer = (
  seed: SecretsSeed = {},
  shape: (library: ReturnType<typeof makeLibrary>) => void = () => undefined,
): SecretsServer => {
  const library = makeLibrary();
  shape(library);
  const base = fakeServer(library);
  const hub = secretsHub(library, seed);
  const sockets: Array<SocketLike> = [];
  const holds: Array<{ method: string; path: string; gate: Promise<void> }> = [];
  return {
    ...hub,
    library,
    holdNext: (method, path) => {
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      holds.push({ method, path, gate });
      return release;
    },
    push: async (frame) =>
      act(async () => {
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await settle();
      }),
    transport: {
      openSocket: () => {
        const socket: SocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          readyState: 1,
          send: () => undefined,
          close: () => undefined,
        };
        sockets.push(socket);
        return socket;
      },
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        const url = new URL(input, 'http://localhost');
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        const method = init?.method ?? 'GET';
        const answer = hub.route(method, url, body) ?? (await base.transport.fetch(input, init));
        const path = url.pathname.replace(/^\/api\/v1/, '');
        const held = holds.findIndex((hold) => hold.method === method && hold.path === path);
        if (held !== -1) {
          await holds.splice(held, 1)[0]?.gate;
        }
        return answer;
      },
    },
  };
};

/** What the app shell adds around every page: the socket that keeps the secrets live. */
const ShellSockets = (): null => {
  useSecretsSocket();
  return null;
};

/**
 * Settings › Secrets in its layout, wired to `transport`, with retries off. A test that reads the
 * query cache passes its own `client`.
 */
export const SecretsHarness = ({
  transport,
  client: given,
  entry = '/settings/secrets',
}: {
  readonly transport: Transport;
  readonly client?: QueryClient;
  /** The address the page opens at, `#hash` included. */
  readonly entry?: string;
}): ReactElement => {
  const [client] = useState(
    () =>
      given ??
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[entry]}>
            <ShellSockets />
            <Routes>
              <Route path="/settings" element={<SettingsLayout />}>
                <Route path="secrets" element={<SecretsPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
