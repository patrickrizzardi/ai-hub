import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { HEAD_MAX_BYTES, parseProxyRequest } from '../sandbox/proxyRequest';
import { answer } from '../sandbox/egress';
import { joinSockets } from '../sandbox/relay';
import type { DialApp } from './reach';
import { PROXY_HEAD_TIMEOUT_MS } from './limits';
import { serveOutside } from './outsideConnect';
import type { OutsideAccess } from './outsideConnect';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export type ProxyListen = { kind: 'socket'; path: string } | { kind: 'loopback' };

export interface DriveProxy {
  port: number | null;
  close: () => Promise<void>;
}

export const startDriveProxy = async (
  dial: DialApp,
  listen: ProxyListen,
  outside: OutsideAccess,
): Promise<DriveProxy> => {
  const open = new Set<Socket>();
  const serve = (client: Socket): void => {
    open.add(client);
    client.once('close', () => open.delete(client));
    client.on('error', () => undefined);
    let head = Buffer.alloc(0);
    const headTimer = setTimeout(() => {
      client.off('data', onData);
      answer(client, 408, 'No complete request head arrived in time');
    }, PROXY_HEAD_TIMEOUT_MS);
    client.once('close', () => clearTimeout(headTimer));
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0 && head.length <= HEAD_MAX_BYTES) return;
      client.off('data', onData);
      client.pause();
      clearTimeout(headTimer);
      if (end < 0 || end > HEAD_MAX_BYTES) {
        answer(client, 431, 'The request head is too large');
        return;
      }
      const request = parseProxyRequest(head.subarray(0, end).toString('latin1'));
      if (request.kind === 'bad') {
        answer(client, 400, request.reason);
        return;
      }
      const rest = head.subarray(end + 4);
      const first =
        request.kind === 'forward'
          ? Buffer.concat([Buffer.from(request.head, 'latin1'), rest])
          : rest;
      if (!LOCAL_HOSTS.has(request.host.toLowerCase())) {
        serveOutside({
          client,
          request,
          first: rest,
          access: outside,
          track: (upstream) => {
            open.add(upstream);
            upstream.once('close', () => open.delete(upstream));
          },
        }).catch(() => {
          answer(client, 502, `${request.host} could not be reached`);
        });
        return;
      }
      dial(request.port).then(
        (upstream) => {
          open.add(upstream);
          upstream.once('close', () => open.delete(upstream));
          if (client.destroyed) {
            upstream.destroy();
            return;
          }
          if (request.kind === 'connect') {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          }
          if (first.length > 0) upstream.write(first);
          joinSockets(client, upstream, null);
          client.resume();
        },
        (error: unknown) => {
          answer(client, 502, error instanceof Error ? error.message : 'could not be reached');
        },
      );
    };
    client.on('data', onData);
  };
  const server: Server = createServer(serve);
  const port = await new Promise<number | null>((resolve, reject) => {
    server.once('error', reject);
    if (listen.kind === 'socket') {
      server.listen({ path: listen.path }, () => resolve(null));
      return;
    }
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('The proxy has no port'));
      } else {
        resolve(address.port);
      }
    });
  });
  return {
    port,
    close: async () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
      }),
  };
};
