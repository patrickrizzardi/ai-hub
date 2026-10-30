import type { ReactElement, ReactNode } from 'react';

/** A side panel's heading: title and chips, a mono line, and a paragraph under it. */
export const Header = ({
  title,
  chips,
  meta,
  children,
}: {
  readonly title: string;
  readonly chips?: ReactNode;
  readonly meta?: ReactNode;
  readonly children?: ReactNode;
}): ReactElement => (
  <div className="grid gap-[7px] border-b border-line px-3.5 pt-3 pb-2.5">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="m-0 text-body leading-[1.25] font-semibold tracking-[-0.01em]">{title}</h2>
      {chips}
    </div>
    {meta === undefined ? null : (
      <div className="font-mono text-small leading-[1.4] text-dim">{meta}</div>
    )}
    {children === undefined ? null : (
      <p className="m-0 text-label leading-[1.45] text-dim">{children}</p>
    )}
  </div>
);

/** A group's small caps label with its count. */
export const GroupLabel = ({
  label,
  count,
}: {
  readonly label: string;
  readonly count: number;
}): ReactElement => (
  <div className="flex justify-between px-3.5 pt-3 pb-1.5 text-micro leading-none font-medium tracking-[0.06em] text-faint uppercase">
    <span>{label}</span>
    <b className="font-mono text-meta font-medium tracking-normal text-dim normal-case">{count}</b>
  </div>
);
