import type { ReactElement, ReactNode } from 'react';

/** A side panel's headline: a small dim heading, a big cyan figure, and one dim line under it. */
export const PanelFigure = ({
  heading,
  figure,
  note,
}: {
  readonly heading: string;
  readonly figure: ReactNode;
  readonly note: ReactNode;
}): ReactElement => (
  <div className="grid gap-2">
    <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">{heading}</h3>
    <span className="text-figure font-semibold tracking-[-0.03em] text-acc">{figure}</span>
    <span className="text-small leading-normal text-dim">{note}</span>
  </div>
);

/** A side panel's other sections: a small dim heading over its contents. */
export const PanelSection = ({
  heading,
  children,
}: {
  readonly heading: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section className="grid gap-1.5">
    <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">{heading}</h3>
    {children}
  </section>
);
