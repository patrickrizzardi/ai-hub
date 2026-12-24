import type { ReactElement } from 'react';

export const Spin = (): ReactElement => (
  <span
    aria-hidden="true"
    className="size-3 flex-none animate-spin rounded-round border-2 border-current border-r-transparent [animation-duration:700ms] motion-reduce:[animation-duration:2s]"
  />
);
