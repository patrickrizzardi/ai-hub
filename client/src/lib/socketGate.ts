import type { QueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

export type SocketChannel = 'inbox' | 'planLimits' | 'pauseAll' | 'backup';

const gateKey = (channel: SocketChannel): readonly ['socketGate', SocketChannel] => [
  'socketGate',
  channel,
];

export const holdReadsUntilSocketOpens = (client: QueryClient, channel: SocketChannel): void => {
  client.setQueryData(gateKey(channel), false);
};

export const releaseReads = (client: QueryClient, channel: SocketChannel): void => {
  client.setQueryData(gateKey(channel), true);
};

export const useSocketKeptQuery = (
  channel: SocketChannel,
): { readonly staleTime: number; readonly enabled: boolean } => {
  const { data: socketIsOpenOrGaveUp } = useQuery({
    queryKey: gateKey(channel),
    queryFn: async () => Promise.resolve(true),
    initialData: true,
    staleTime: Number.POSITIVE_INFINITY,
    enabled: false,
  });
  return { staleTime: Number.POSITIVE_INFINITY, enabled: socketIsOpenOrGaveUp };
};
