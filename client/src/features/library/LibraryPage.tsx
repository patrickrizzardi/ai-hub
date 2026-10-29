import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';

export const LibraryPage = (): ReactElement => (
  <EmptyState
    title="Library"
    description="Agents, rules and runbooks will be listed and edited here."
    className="h-full"
  />
);
