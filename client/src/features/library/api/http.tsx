import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext } from 'react';

/** The base every REST path is joined to. The dev server forwards it to the hub's server. */
export const apiBase = '/api/v1';

/** What a socket needs from the browser's WebSocket: opening one is injectable like fetch. */
export interface SocketLike {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  /** The browser's `readyState`; only `WebSocket.OPEN` (1) accepts a frame. */
  readonly readyState: number;
  /** Queues one text frame; only called once `onopen` has fired. */
  send: (data: string) => void;
  close: () => void;
}

export interface Transport {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Opens the user's socket; null where there is none to open (a test that does not need one). */
  readonly openSocket: ((url: string) => SocketLike) | null;
  /**
   * Called when an answer or a socket suggests the sign-in has ended: a 401 from any route outside
   * /auth, a socket the hub closed with 1008, or a socket that never opened. The sign-in gate
   * (features/auth/AuthGate.tsx) sets it to re-ask the hub who is signed in; unset, nothing is asked.
   */
  readonly onSessionLost?: () => void;
}

const browserTransport: Transport = {
  fetch: async (input, init) => globalThis.fetch(input, init),
  openSocket: (url) => new WebSocket(url),
};

const TransportContext = createContext<Transport>(browserTransport);

/**
 * Supplies how the Library reaches the server. The app uses the browser's fetch and WebSocket;
 * a test passes its own, so the network is mocked at the HTTP boundary and nothing global is
 * replaced.
 */
export const TransportProvider = ({
  transport,
  children,
}: {
  readonly transport: Transport;
  readonly children: ReactNode;
}): ReactElement => (
  <TransportContext.Provider value={transport}>{children}</TransportContext.Provider>
);

export const useTransport = (): Transport => useContext(TransportContext);

/** A failed request: `message` is the server's `error`, written to be shown. */
export class ApiError extends Error {
  readonly status: number;
  readonly issues: ReadonlyArray<{ path: string; message: string }>;

  /** The answer's whole JSON body, for a refusal that carries more than its message (a 409's `current`). */
  readonly body: unknown;

  constructor(
    status: number,
    message: string,
    issues: ReadonlyArray<{ path: string; message: string }> = [],
    body: unknown = undefined,
  ) {
    super(message);
    this.status = status;
    this.issues = issues;
    this.body = body;
  }
}

const readError = async (response: Response): Promise<ApiError> => {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      issues?: Array<{ path: string; message: string }>;
    };
    const message =
      typeof body.error === 'string' ? body.error : `The server answered ${response.status}`;
    return new ApiError(response.status, message, body.issues ?? [], body);
  } catch {
    return new ApiError(response.status, `The server answered ${response.status}`);
  }
};

export type Request = <Body>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  /** `signal` aborts the request, which then rejects with the signal's reason. */
  options?: { readonly signal?: AbortSignal },
) => Promise<Body>;

/** A JSON request against the API; a non-2xx answer throws an ApiError carrying its message. */
export const makeRequest =
  (transport: Transport): Request =>
  async <Body,>(
    method: string,
    path: string,
    body?: unknown,
    options?: { readonly signal?: AbortSignal },
  ): Promise<Body> => {
    const response = await transport.fetch(`${apiBase}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) {
      // a 401 from /auth is an answer about the attempt itself (a wrong password, nobody signed in)
      if (response.status === 401 && !path.startsWith('/auth/')) {
        transport.onSessionLost?.();
      }
      throw await readError(response);
    }
    if (response.status === 204) {
      return undefined as Body;
    }
    return (await response.json()) as Body;
  };

export const useRequest = (): Request => makeRequest(useTransport());
