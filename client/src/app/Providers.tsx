import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { TooltipProvider } from '@/components/ui/Tooltip';

/**
 * Server state (TanStack Query) and the shared tooltip delay. The query client is created once per
 * mount. A page reload and every socket reconnect refetch over GET, so a stale cache is never the
 * source of truth.
 */
export const Providers = ({ children }: { readonly children: ReactNode }): ReactElement => {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { refetchOnReconnect: true, retry: 1 } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
};
