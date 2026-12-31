import type { ReactElement, ReactNode } from 'react';

export const ShowcaseSection = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section className="grid gap-3 border-b border-line-solid pb-6">
    <h2 className="m-0 text-label font-medium text-dim">{title}</h2>
    {children}
  </section>
);

export const ShowcaseRow = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-3">{children}</div>
);
