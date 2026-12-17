import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { TooltipProvider } from '@/components/ui/Tooltip';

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
