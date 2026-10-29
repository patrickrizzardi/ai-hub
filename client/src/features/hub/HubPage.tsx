import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';

export const HubPage = (): ReactElement => (
  <EmptyState
    title="Coming soon"
    description="The hub overview, with your agents, sessions and limits on one screen, is not built yet."
    className="h-full"
  />
);
