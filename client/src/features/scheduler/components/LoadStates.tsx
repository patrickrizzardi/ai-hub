import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { describeFailure } from '@/lib/failure';

/** The loading skeleton: bars where the rows will be, and a line saying what is loading (docs/mockups frame 12). */
export const LoadingSkeleton = ({ what }: { readonly what: string }): ReactElement => (
  <div role="status" className="grid gap-2.5 p-3.5">
    <div className="h-3 w-1/2 rounded-chip bg-surface-3" />
    <div className="h-3 w-[70%] rounded-chip bg-surface-3" />
    <div className="h-3 w-2/5 rounded-chip bg-surface-3" />
    <span className="text-small text-dim">Loading {what}…</span>
  </div>
);

/** "Can't load": a warning with Try again (docs/mockups frame 12). */
export const LoadFailure = ({
  what,
  error,
  onRetry,
}: {
  readonly what: string;
  readonly error: unknown;
  readonly onRetry: () => void;
}): ReactElement => (
  <div className="p-4">
    <Banner tone="warn" role="alert">
      <b>The {what} could not be loaded.</b> {describeFailure(error).message}
      <Button variant="secondary" size="sm" className="ml-2" onClick={onRetry}>
        Try again
      </Button>
    </Banner>
  </div>
);
