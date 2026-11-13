import type { ReactElement, ReactNode } from 'react';

/** A hint under a field: what it takes, in the dim face. */
export const FieldHint = ({
  id,
  children,
}: {
  readonly id?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <span {...(id === undefined ? {} : { id })} className="text-small leading-[1.4] text-dim">
    {children}
  </span>
);

/** What is wrong with a field, under it, saying how to fix it; the mark keeps it from relying on colour. */
export const FieldError = ({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}): ReactElement => (
  <span id={id} role="alert" className="text-small leading-[1.4] text-crit">
    ✕ {children}
  </span>
);
