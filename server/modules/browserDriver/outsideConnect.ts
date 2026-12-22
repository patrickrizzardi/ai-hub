import type { Socket } from 'node:net';
import {
  answer,
  CONNECT_TIMEOUT_MS,
  connectFor,
  defaultDial,
  defaultResolve,
  IDLE_TIMEOUT_MS,
  joinSockets,
  localAddresses,
  openChecked,
} from '../sandbox';
import type { ProxyDeps } from '../sandbox';
import { listedEntryFor } from './hostEntry';
import type { HostEntry } from './hostEntry';

export interface OutsideAccess extends ProxyDeps {
  allowedHosts: () => Promise<ReadonlyArray<HostEntry>>;
}

export const hubOutsideAccess = (allowedHosts: OutsideAccess['allowedHosts']): OutsideAccess => ({
  allowedHosts,
  resolve: defaultResolve,
  dial: defaultDial,
  local: localAddresses(),
});

interface OutsideRequest {
  kind: 'connect' | 'forward';
  host: string;
  port: number;
}

export interface OutsideServing {
  client: Socket;
  request: OutsideRequest;
  first: Buffer;
  access: OutsideAccess;
  track: (socket: Socket) => void;
}

const refuse = (client: Socket, host: string, port: number, reason: string): void => {
  console.warn(`Browser drive refused ${JSON.stringify(`${host}:${port}`)}: ${reason}`);
  answer(client, 403, `${host}:${port} is refused: ${reason}`);
};

const readAllowedHosts = async (
  access: OutsideAccess,
): Promise<ReadonlyArray<HostEntry> | null> => {
  try {
    return await access.allowedHosts();
  } catch {
    return null;
  }
};

export const serveOutside = async (serving: OutsideServing): Promise<void> => {
  const { client, request, first, access, track } = serving;
  const { host, port } = request;
  if (request.kind !== 'connect') {
    refuse(client, host, port, 'outside hosts are reached over https only, through CONNECT');
    return;
  }
  const allowed = await readAllowedHosts(access);
  if (allowed === null) {
    answer(client, 502, "The project's allowed browser hosts could not be read");
    return;
  }
  if (listedEntryFor(allowed, host, port) === null) {
    refuse(client, host, port, "it is not on the project's allowed browser hosts");
    return;
  }
  connectFor(
    client,
    openChecked(host, port, access),
    (upstream) => {
      track(upstream);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (first.length > 0) upstream.write(first);
      joinSockets(client, upstream, IDLE_TIMEOUT_MS);
      client.resume();
    },
    (failure, detail) => {
      if (failure === 'gone') return;
      if (failure === 'refused') {
        refuse(client, host, port, detail);
        return;
      }
      console.warn(
        `Browser drive could not reach ${JSON.stringify(`${host}:${port}`)} (${failure})`,
      );
      if (failure === 'timeout') {
        answer(client, 504, `${host}:${port} did not answer within ${CONNECT_TIMEOUT_MS / 1000} s`);
      } else {
        answer(client, 502, `${host}:${port} could not be reached`);
      }
    },
  );
};
