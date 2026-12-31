import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

export const readAgainWhenOut = (client: QueryClient, queryKey: ReadonlyArray<string>): void => {
  if (client.isFetching({ queryKey }) > 0) {
    inBackground(client.invalidateQueries({ queryKey }));
  }
};
