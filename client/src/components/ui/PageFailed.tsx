import type { ReactElement, ReactNode } from 'react';

import { EmptyState } from './EmptyState';

interface PageFailedProps {
  readonly what: string;
  readonly message: string;
  readonly action?: ReactNode;
}

export const PageFailed = ({ what, message, action }: PageFailedProps): ReactElement => (
  <EmptyState
    className="h-full"
    title={`The ${what} could not be loaded`}
    description={message}
    action={action}
  />
);
