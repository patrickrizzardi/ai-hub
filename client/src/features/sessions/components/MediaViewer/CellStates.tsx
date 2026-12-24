import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

export const cellLook =
  'relative block aspect-[4/3] w-full overflow-hidden rounded-chip border-0 bg-bg p-0 text-left ring-1 ring-line ring-inset @max-[600px]:aspect-square';

export const LoadingCover = ({
  name,
  slow,
}: {
  readonly name: string;
  readonly slow: boolean;
}): ReactElement => (
  <span className="absolute inset-0 grid place-items-center bg-surface">
    {slow ? <Spinner size={18} label={`Loading ${name}`} /> : null}
  </span>
);

export const ErrorCell = ({
  name,
  onRetry,
}: {
  readonly name: string;
  readonly onRetry: () => void;
}): ReactElement => (
  <div
    className={cx(
      cellLook,
      'grid content-center justify-items-center gap-1.5 bg-surface p-2 text-center text-small text-prose',
    )}
  >
    <span className="flex items-center gap-1 text-warn">
      <Icon name="warn" size={14} />
      <span className="@max-[600px]:hidden">Couldn’t load</span>
    </span>
    <span className="[overflow-wrap:anywhere] @max-[600px]:hidden">{name}</span>
    <button
      type="button"
      onClick={onRetry}
      aria-label={`Couldn’t load ${name}. Retry`}
      className="inline-flex h-7 items-center gap-1.5 rounded-control border-0 bg-surface-2 px-2.5 text-small leading-none font-medium text-fg ring-1 ring-control-edge ring-inset @max-[600px]:size-10 @max-[600px]:justify-center @max-[600px]:p-0"
    >
      <Icon name="retry" size={14} />
      <span className="@max-[600px]:hidden">Retry</span>
    </button>
  </div>
);
