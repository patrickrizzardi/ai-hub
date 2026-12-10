import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

export const PullNote = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid justify-items-start gap-2.5 rounded-control bg-panel px-4 py-3.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset [&_b]:font-medium [&_b]:text-fg">
    {children}
  </div>
);

export const PullLoading = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div
    role="status"
    className="flex items-center gap-2.5 rounded-control bg-panel px-4 py-3.5 text-ui text-dim ring-1 ring-line ring-inset"
  >
    <Spinner size={16} label="Loading" />
    {children}
  </div>
);

export const PullFailure = ({
  children,
  onRetry,
}: {
  readonly children: ReactNode;
  readonly onRetry: () => void;
}): ReactElement => (
  <PullNote>
    <p role="alert" className="m-0 flex items-start gap-2 text-ui leading-snug text-crit">
      <Icon name="warn" size={15} className="mt-px flex-none" />
      <span>{children}</span>
    </p>
    <TryAgain onRetry={onRetry} />
  </PullNote>
);

export const TryAgain = ({ onRetry }: { readonly onRetry: () => void }): ReactElement => (
  <Button variant="secondary" size="sm" onClick={onRetry} className="gap-1.5 max-sm:min-h-11">
    <Icon name="retry" size={13} />
    Try again
  </Button>
);

export const PullAction = ({
  children,
  onPress,
}: {
  readonly children: ReactNode;
  readonly onPress: () => void;
}): ReactElement => (
  <Button variant="secondary" size="sm" onClick={onPress} className="max-sm:min-h-11">
    {children}
  </Button>
);

export const PullCutNotice = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <PullNote>
    <span>
      <Icon name="info" size={14} className="mr-1.5 inline align-[-2px]" />
      {children}
    </span>
  </PullNote>
);
