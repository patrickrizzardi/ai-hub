import type { ReactElement, ReactNode } from 'react';

/** The head of an agent's turn: its name over a cyan ring mark. */
export const AgentName = ({ name }: { readonly name: string }): ReactElement => (
  <span className="flex items-center gap-2 text-small leading-none font-semibold text-fg">
    <span
      aria-hidden="true"
      className="grid size-4 place-items-center rounded-round border-[1.5px] border-acc"
    >
      <span className="size-[5px] rounded-round bg-acc" />
    </span>
    {name}
  </span>
);

/**
 * An agent's turn: its name over a cyan ring mark, then what it said, unboxed on the left. The
 * children are its narration (`InterimLine`), dispatch cards and `FinalAnswer`. Place it in a grid
 * column, the way the transcript lays out its messages.
 */
export const AgentMessage = ({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
    <AgentName name={name} />
    {children}
  </div>
);

/** Mid-turn narration: small, dim and marked with an arrow, plainly not the answer. */
export const InterimLine = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex items-baseline gap-2 pl-6 text-ui leading-normal text-dim">
    <span aria-hidden="true" className="text-faint">
      ↳
    </span>
    <span className="min-w-0">{children}</span>
  </div>
);
