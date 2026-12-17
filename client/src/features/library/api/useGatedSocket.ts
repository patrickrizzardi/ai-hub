import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { SocketChannel } from '@/lib/socketGate';
import { holdReadsUntilSocketOpens, releaseReads } from '@/lib/socketGate';

import { useTransport } from './http';
import type { SocketConnection, SocketHandlers } from './useReconnectingSocket';
import { useReconnectingSocket } from './useReconnectingSocket';

export const useGatedSocket = (
  channel: SocketChannel,
  handlers: SocketHandlers,
): SocketConnection => {
  const client = useQueryClient();
  const { openSocket } = useTransport();
  useState(() => {
    if (openSocket !== null) {
      holdReadsUntilSocketOpens(client, channel);
    }
  });
  return useReconnectingSocket({
    ...handlers,
    onOpen: (opening) => {
      releaseReads(client, channel);
      handlers.onOpen(opening);
    },
    onDrop: (retry) => {
      releaseReads(client, channel);
      handlers.onDrop?.(retry);
    },
  });
};
