import type { ReactElement } from 'react';

const Bar = ({ width }: { readonly width: string }): ReactElement => (
  <div className="h-3 rounded-chip bg-surface-2" style={{ width }} />
);

const Block = ({ widths }: { readonly widths: ReadonlyArray<string> }): ReactElement => (
  <div className="grid gap-2.5 rounded-control border border-line bg-surface px-3 py-3.5">
    {widths.map((width, position) => (
      <Bar key={position} width={width} />
    ))}
  </div>
);

export const LoadingSkeleton = (): ReactElement => (
  <div aria-busy="true" className="grid gap-[inherit]">
    <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-ui leading-normal text-dim">
      <h1 className="m-0 text-title leading-normal font-semibold tracking-[-0.015em] text-fg">
        Lessons
      </h1>
      <span>Loading lessons and reviews…</span>
    </div>
    <section aria-label="Lessons to decide" className="grid gap-3">
      <h2 className="m-0 border-0 pt-2 text-row leading-normal font-semibold text-fg">
        Lessons to decide
      </h2>
      <Block widths={['60%', '35%']} />
      <Block widths={['60%', '35%']} />
      <Block widths={['60%', '35%']} />
    </section>
    <section aria-label="Review stuck" className="grid gap-3">
      <h2 className="m-0 border-t border-line pt-2 text-row leading-normal font-semibold text-fg">
        Review stuck
      </h2>
      <Block widths={['70%', '30%', '65%', '25%']} />
    </section>
  </div>
);
