import type { ReactElement, ReactNode } from 'react';
import { Fragment } from 'react';

interface Pair {
  readonly label: ReactNode;
  readonly value: ReactNode;
}

/** Labels on the left, mono figures on the right, as in a side panel's facts. */
export const KeyValueList = ({ items }: { readonly items: ReadonlyArray<Pair> }): ReactElement => (
  <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-ui leading-[1.3]">
    {items.map((item, index) => (
      <Fragment key={index}>
        <dt className="text-dim">{item.label}</dt>
        <dd className="m-0 text-right font-mono tabular-nums">{item.value}</dd>
      </Fragment>
    ))}
  </dl>
);
