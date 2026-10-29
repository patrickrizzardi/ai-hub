import type { ReactElement, ReactNode } from 'react';

/** A key as the hints spell it: "Ctrl", "Enter". */
export const Kbd = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <kbd className="rounded-chip bg-surface-2 px-[5px] py-px font-mono text-micro text-dim">
    {children}
  </kbd>
);
