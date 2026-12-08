import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { createMemoryRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import * as v from 'valibot';

import type { AuthUser } from '@shared/validation/Auth';
import {
  ChangePasswordSchema,
  EMAIL_TAKEN,
  LoginSchema,
  SignupSchema,
  WRONG_CREDENTIALS,
  WRONG_CURRENT_PASSWORD,
} from '@shared/validation/Auth';

import { TopBar } from '@/app/TopBar';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider, useRequest } from '../library/api/http';
import { useReconnectingSocket } from '../library/api/useReconnectingSocket';
import { AccountPage } from './AccountPage';
import { withSignIn } from './routes';
import { useAccountMenu } from './useAccountMenu';

/*
 * A small in-memory hub for the sign-in flow tests. The network is mocked at the HTTP boundary (the
 * injected fetch and socket), so the pages' real request code runs. Bodies are judged by the hub's
 * own schemas (shared/validation/Auth.ts) and refused the way server/transport/http/auth.ts refuses
 * them. One browser talks to it, so the session cookie is one field: who it signs in, or nobody.
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const notSignedIn = (): Response => json({ error: 'Not signed in' }, 401);

const invalid = (issues: ReadonlyArray<v.BaseIssue<unknown>>): Response =>
  json(
    {
      error: 'Invalid input',
      issues: issues.map((issue) => ({ path: v.getDotPath(issue) ?? '', message: issue.message })),
    },
    400,
  );

interface Account extends AuthUser {
  password: string;
}

/** A socket the test drives: it opens, and closes with whatever code the test gives. */
export interface FakeSocket extends SocketLike {
  readonly closeWith: (code: number) => void;
}

export interface AuthServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  readonly sockets: Array<FakeSocket>;
  /** The session ends on the hub's side, as an expiry or a sign-out elsewhere would end it. */
  readonly endSession: () => void;
  /** The browser's cookie now signs in another account, as a sign-in in another tab would. */
  readonly signInElsewhere: (email: string) => void;
  /** The next request to `path` fails as a network failure does, with no answer at all. */
  readonly dropNext: (path: string) => void;
  /** The hub's rate limit answers every request to `path` with 429 until `stopThrottling` is called. */
  readonly throttle: (path: string) => void;
  readonly stopThrottling: (path: string) => void;
  /**
   * The next request to `path` is answered as the hub stands now, but the answer is held in flight
   * until the returned function lets it arrive.
   */
  readonly holdNext: (path: string) => () => void;
}

/** The hub with `accounts` signed up, and `signedIn` (an email) signed in, or nobody. */
export const fakeAuthServer = (
  accounts: ReadonlyArray<Omit<Account, 'id'>>,
  signedIn: string | null = null,
): AuthServer => {
  const users: Array<Account> = accounts.map((account, index) => ({ ...account, id: index + 1 }));
  let session: Account | null = users.find((user) => user.email === signedIn) ?? null;
  const requests: Array<Recorded> = [];
  const sockets: Array<FakeSocket> = [];
  const dropped = new Set<string>();
  const throttled = new Set<string>();
  const held = new Map<string, Promise<unknown>>();
  const view = ({ id, name, email }: Account): { user: AuthUser } => ({
    user: { id, name, email },
  });

  const signIn = (body: unknown): Response => {
    const parsed = v.safeParse(LoginSchema, body);
    if (!parsed.success) return invalid(parsed.issues);
    const user = users.find((one) => one.email === parsed.output.email);
    if (user?.password !== parsed.output.password) return json({ error: WRONG_CREDENTIALS }, 401);
    session = user;
    return json(view(user));
  };

  const signUp = (body: unknown): Response => {
    const parsed = v.safeParse(SignupSchema, body);
    if (!parsed.success) return invalid(parsed.issues);
    if (users.some((one) => one.email === parsed.output.email)) {
      return json({ error: EMAIL_TAKEN }, 409);
    }
    const user = { ...parsed.output, id: users.length + 1 };
    users.push(user);
    session = user;
    return json(view(user), 201);
  };

  const changePassword = (caller: Account, body: unknown): Response => {
    const parsed = v.safeParse(ChangePasswordSchema, body);
    if (!parsed.success) return invalid(parsed.issues);
    if (parsed.output.currentPassword !== caller.password) {
      return json(
        {
          error: 'Invalid input',
          issues: [{ path: 'currentPassword', message: WRONG_CURRENT_PASSWORD }],
        },
        400,
      );
    }
    caller.password = parsed.output.newPassword;
    return json(null, 204);
  };

  const answer = (method: string, path: string, body: unknown): Response => {
    requests.push({ method, path, body });
    if (throttled.has(path)) return json({ error: 'Too many requests' }, 429);
    if (method === 'POST' && path === '/auth/login') return signIn(body);
    if (method === 'POST' && path === '/auth/signup') return signUp(body);
    if (session === null) return notSignedIn();
    if (method === 'GET' && path === '/auth/me') return json(view(session));
    if (method === 'POST' && path === '/auth/logout') {
      session = null;
      return json(null, 204);
    }
    if (method === 'POST' && path === '/auth/password') return changePassword(session, body);
    if (method === 'GET' && path === '/probe') return json({ value: 'fresh' });
    return json({ error: `No fake route for ${method} ${path}` }, 404);
  };

  return {
    requests,
    sockets,
    endSession: () => {
      session = null;
    },
    signInElsewhere: (email) => {
      session = users.find((user) => user.email === email) ?? null;
    },
    dropNext: (path) => {
      dropped.add(path);
    },
    throttle: (path) => {
      throttled.add(path);
    },
    stopThrottling: (path) => {
      throttled.delete(path);
    },
    holdNext: (path) => {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      held.set(path, promise);
      return () => {
        resolve(undefined);
      };
    },
    transport: {
      openSocket: () => {
        const socket: FakeSocket = {
          onopen: null,
          onmessage: null,
          onclose: null,
          readyState: 1,
          send: () => undefined,
          close: () => undefined,
          closeWith: (code) => socket.onclose?.(new CloseEvent('close', { code })),
        };
        sockets.push(socket);
        // the hub accepts the upgrade on a later tick
        queueMicrotask(() => socket.onopen?.(new Event('open')));
        return socket;
      },
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        const path = input.replace(/^\/api\/v1/, '');
        if (dropped.delete(path)) {
          throw new TypeError('Failed to fetch');
        }
        const reply = answer(init?.method ?? 'GET', path, body);
        const hold = held.get(path);
        held.delete(path);
        await hold;
        return reply;
      },
    },
  };
};

/** A page of the app that reads the hub and keeps a socket open, as every shell page does. */
const LibraryProbe = (): ReactElement => {
  const request = useRequest();
  useReconnectingSocket({ onFrame: () => undefined, onOpen: () => undefined });
  const probe = useQuery({
    queryKey: ['probe'],
    queryFn: async () => request<{ value: string }>('GET', '/probe'),
  });
  return <p>Library page: {probe.data?.value ?? 'loading'}</p>;
};

/**
 * A stand-in for the app shell: the real top bar, with its section links and the account menu as
 * AppShell wires it, over the page in the address, without the shell's sockets and meters.
 */
const Shell = (): ReactElement => (
  <div>
    <TopBar account={useAccountMenu()} />
    <Outlet />
  </div>
);

/** The app's sign-in routes around a stand-in shell, at `path`, with retries off. */
export const renderAuthApp = (
  transport: Transport,
  path: string,
): {
  readonly app: ReactElement;
  readonly router: ReturnType<typeof createMemoryRouter>;
  readonly client: QueryClient;
} => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    withSignIn({
      element: <Shell />,
      children: [
        { index: true, element: <Navigate to="/hub" replace /> },
        { path: 'hub', element: <p>Hub page</p> },
        { path: 'library', element: <LibraryProbe /> },
        { path: 'settings/account', element: <AccountPage /> },
      ],
    }),
    { initialEntries: [path] },
  );
  return {
    router,
    client,
    app: (
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <RouterProvider router={router} />
        </TransportProvider>
      </QueryClientProvider>
    ),
  };
};
