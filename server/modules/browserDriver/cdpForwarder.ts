import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';

export interface CdpForwarder {
  url: string;
  close: () => Promise<void>;
}

export const startCdpForwarder = async (dialCdp: () => Promise<Socket>): Promise<CdpForwarder> => {
  const open = new Set<Socket>();
  const server: Server = createServer((client) => {
    open.add(client);
    client.once('close', () => open.delete(client));
    client.on('error', () => undefined);
    client.pause();
    dialCdp().then(
      (browserSide) => {
        open.add(browserSide);
        browserSide.once('close', () => open.delete(browserSide));
        browserSide.on('error', () => client.destroy());
        client.on('close', () => browserSide.destroy());
        browserSide.on('close', () => client.destroy());
        client.pipe(browserSide).pipe(client);
        client.resume();
        browserSide.resume();
      },
      () => {
        client.destroy();
      },
    );
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('The DevTools forwarder has no port'));
      } else {
        resolve(address.port);
      }
    });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
      }),
  };
};
