import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';

export const Legend = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <legend className="mb-1.5 p-0 text-label font-medium text-fg">{children}</legend>
);

export const LaterTag = (): ReactElement => (
  <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-micro font-medium text-prose">
    Later
  </span>
);

export const FieldProblem = ({
  id,
  children,
}: {
  readonly id?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <p
    id={id}
    tabIndex={id === undefined ? undefined : -1}
    className="mt-1.5 mb-0 flex gap-1.5 text-small leading-normal text-crit"
  >
    <Icon name="warn" size={13} className="mt-px flex-none" />
    <span>{children}</span>
  </p>
);
