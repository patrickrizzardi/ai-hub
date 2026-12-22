import type { ReactElement, ReactNode } from 'react';
import { useEffect, useState } from 'react';

import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

const SLOW_LOAD_MS = 1000;

export const useSlowLoad = (waiting: boolean): boolean => {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return (): void => clearTimeout(timer);
  }, [waiting]);
  return slow;
};

const MediaStatus = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="absolute inset-0 grid content-center justify-items-center gap-2 p-3 text-center text-ui leading-[1.3] text-prose">
    {children}
  </div>
);

export const MediaLoading = ({ words }: { readonly words: string }): ReactElement => (
  <MediaStatus>
    <div className="flex items-center justify-center gap-2">
      <Spinner size={12} label={words} />
      <span className="[overflow-wrap:anywhere]">{words}</span>
    </div>
  </MediaStatus>
);

export const MediaFailure = ({
  words,
  children,
}: {
  readonly words: string;
  readonly children: ReactNode;
}): ReactElement => (
  <MediaStatus>
    <Icon name="warn" size={16} className="text-warn" />
    <span role="alert" className="[overflow-wrap:anywhere]">
      {words}
    </span>
    <div className="flex flex-wrap items-center justify-center gap-2">{children}</div>
  </MediaStatus>
);

export const RetryButton = ({
  onRetry,
  quiet = false,
}: {
  readonly onRetry: () => void;
  readonly quiet?: boolean;
}): ReactElement => (
  <button
    type="button"
    onClick={onRetry}
    className={cx(buttonClasses(quiet ? 'ghost' : 'secondary', 'sm'), 'min-h-7')}
  >
    <Icon name="retry" size={13} />
    Retry
  </button>
);

export const mediaBoxLook =
  'relative overflow-hidden rounded-control bg-surface ring-1 ring-line ring-inset';
