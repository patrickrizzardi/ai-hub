import { act } from '@testing-library/react';

import type { SocketLike } from '../library/api/http';
import { fakeSocket, settle } from '@/test/kit';

export interface FakeSocketHub {
  readonly openSocket: () => SocketLike;
  readonly push: (frame: unknown) => Promise<void>;
  readonly openSockets: () => Promise<void>;
  readonly dropSockets: () => Promise<void>;
  readonly failSocketAttempts: () => Promise<void>;
}

export const fakeSocketHub = (holdSocketsClosed: boolean): FakeSocketHub => {
  const sockets: Array<SocketLike> = [];
  const open = new Set<SocketLike>();
  const everOpened = new Set<SocketLike>();

  const openOne = (socket: SocketLike): void => {
    everOpened.add(socket);
    open.add(socket);
    socket.onopen?.(new Event('open'));
  };
  const closeOne = (socket: SocketLike): void => {
    open.delete(socket);
    socket.onclose?.({ code: 1006 } as CloseEvent);
  };
  const inAct = async (work: () => void): Promise<void> =>
    act(async () => {
      work();
      await settle();
    });

  return {
    openSocket: () => {
      const socket = fakeSocket();
      sockets.push(socket);
      if (!holdSocketsClosed) {
        queueMicrotask(() => {
          openOne(socket);
        });
      }
      return socket;
    },
    openSockets: async () =>
      inAct(() => {
        sockets.filter((made) => !everOpened.has(made)).forEach(openOne);
      }),
    failSocketAttempts: async () =>
      inAct(() => {
        for (const socket of sockets.filter((made) => !everOpened.has(made))) {
          everOpened.add(socket);
          closeOne(socket);
        }
      }),
    dropSockets: async () =>
      inAct(() => {
        sockets.filter((made) => open.has(made)).forEach(closeOne);
      }),
    push: async (frame) =>
      inAct(() => {
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
      }),
  };
};
