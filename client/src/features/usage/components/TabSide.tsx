import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef } from 'react';

import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { Clock } from '../logic/tableColumns';
import { formatCell } from '../logic/tableColumns';
import type { TabTableSpec } from './TabTable';

/*
 * The right-hand column on a tab other than Spend (docs/mockups/usage.html, `tabSide`): with no row
 * picked, where the tab's figures come from; with one picked, everything the row holds, hidden
 * columns included, the table's own extras beneath (a list of its misses, its calls), and a close
 * button (Escape closes it too). On a phone the column takes the list's place and a link back to the
 * tab sits above the name.
 */

export const panel = 'grid content-start gap-[18px] px-4 pt-4 pb-6';

export const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section aria-label={title} className="grid gap-2">
    <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">{title}</h3>
    {children}
  </section>
);

export const Hint = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-label leading-normal text-dim [&_b]:font-medium [&_b]:text-fg">
    {children}
  </p>
);

export interface Line {
  readonly key: string;
  readonly name: string;
  /** The right-hand figure; leave out for a line that is only a name and what is under it. */
  readonly figure?: string;
  /** A word after the figure in the critical colour ("error", "failed"). */
  readonly flag?: string;
  /** The name is code (a command): in the mono face, wrapping rather than cut short. */
  readonly mono?: boolean;
  /** A second line under the name and figure. */
  readonly more?: string;
  /** A third line: a call's label in full, in the mono face, wrapping where it must. */
  readonly code?: string;
}

/** A list in a side panel: each line a name and a figure, and under them what else is known of it. */
export const Lines = ({ lines }: { readonly lines: ReadonlyArray<Line> }): ReactElement => (
  <div className="grid">
    {lines.map((line) => (
      <div
        key={line.key}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-0.5 border-b border-line py-1.5 text-label leading-normal"
      >
        <span
          className={
            line.mono === true
              ? 'font-mono text-meta leading-[1.45] [overflow-wrap:anywhere]'
              : 'truncate'
          }
        >
          {line.name}
        </span>
        <span className="text-right font-mono text-dim tabular-nums">
          {line.figure}
          {line.flag === undefined ? null : (
            <>
              {line.figure === undefined ? null : ' · '}
              <b className="font-medium text-crit">{line.flag}</b>
            </>
          )}
        </span>
        {line.more === undefined ? null : (
          <span className="col-span-full text-right font-mono text-meta leading-normal text-faint">
            {line.more}
          </span>
        )}
        {line.code === undefined ? null : (
          <span className="col-span-full font-mono text-meta leading-[1.45] [overflow-wrap:anywhere]">
            {line.code}
          </span>
        )}
      </div>
    ))}
  </div>
);

export interface Fact {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
  /** What the label means, where it could be read two ways. */
  readonly tip?: string;
  /** Drawn faint: an estimate. */
  readonly muted?: boolean;
}

/** The look of a list of labelled figures (the mockup's `.kv`): rows 1.5 lines of 13px and 7px apart. */
export const factsClass =
  'm-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-[7px] text-ui leading-normal [&_dd]:m-0 [&_dd]:text-right [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-dim';

/** A list of labelled figures (the mockup's `.kv`): a side panel's columns, a panel's figures. */
export const Facts = ({ facts }: { readonly facts: ReadonlyArray<Fact> }): ReactElement => (
  <dl className={factsClass}>
    {facts.map((fact) => (
      <div key={fact.key} className="contents">
        <dt>
          {fact.tip === undefined ? (
            fact.label
          ) : (
            <Tooltip content={fact.tip}>
              <span tabIndex={0}>{fact.label}</span>
            </Tooltip>
          )}
        </dt>
        <dd className={cx(fact.muted === true && 'text-faint')}>{fact.value}</dd>
      </div>
    ))}
  </dl>
);

/** A sentence set apart on the panel by an accent rule: a long text of the row, or a note on it. */
export const Callout = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 rounded-control bg-bg px-3 py-2.5 text-ui leading-normal shadow-[inset_2px_0_0_var(--color-acc)]">
    {children}
  </p>
);

/** With nothing picked: what the tab's figures are read from, and how to see a row's. */
export const TabAbout = ({ about }: { readonly about: ReactNode }): ReactElement => (
  <div className={panel}>
    <Section title="Where these figures come from">{about}</Section>
    <Hint>Pick a row for everything it holds, the columns the table hides included.</Hint>
  </div>
);

interface TabSideProps<Row> {
  readonly spec: TabTableSpec<Row>;
  /** The tab's name, on the link back to it. */
  readonly tabName: string;
  /** The picked row; null when it is not in the range any more. */
  readonly row: Row | null;
  /** What the table says of a row that is gone: the name it was picked by. */
  readonly pickedName: string;
  readonly rangeWords: string;
  readonly extra?: (row: Row) => ReactNode;
  readonly onClose: () => void;
  readonly phone: boolean;
  /** Counts the rows picked; each one moves focus into the panel. */
  readonly focusSignal: number;
  /** What a `when` figure reads against. */
  readonly clock: Clock;
}

/** What a view hands every TabSide it draws: the tab, the range, how to close, the layout and the clock. */
export type SideContext = Pick<
  TabSideProps<unknown>,
  'tabName' | 'rangeWords' | 'onClose' | 'phone' | 'focusSignal' | 'clock'
>;

export const TabSide = <Row,>({
  spec,
  tabName,
  row,
  pickedName,
  rangeWords,
  extra,
  onClose,
  phone,
  focusSignal,
  clock,
}: TabSideProps<Row>): ReactElement => {
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusSignal > 0) {
      (phone ? back : heading).current?.focus();
    }
  }, [focusSignal]);
  const shown = spec.columns
    .slice(1)
    .filter((column) => column.tableOnly !== true && column.noPanel !== true);
  const figures = shown.filter((column) => column.wide !== true);
  const texts = shown.filter((column) => column.wide === true);
  return (
    <div className={panel}>
      <div className="flex items-start justify-between gap-2.5">
        <div className="grid gap-2">
          <button
            ref={back}
            type="button"
            aria-label={`Back to ${tabName}`}
            onClick={onClose}
            className="hidden min-h-10 items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-dim max-[700px]:inline-flex"
          >
            <Icon name="left" size={16} />
            {tabName}
          </button>
          <span className="text-ui leading-[1.2] font-medium text-dim">{spec.title}</span>
          <h2
            ref={heading}
            tabIndex={-1}
            className="m-0 text-title leading-[1.25] font-semibold tracking-[-0.015em]"
          >
            {row === null ? pickedName : spec.rowName(row)}
          </h2>
        </div>
        <IconButton
          aria-label="Close details"
          onClick={onClose}
          className="size-[30px] max-[700px]:hidden"
        >
          <Icon name="close" size={16} />
        </IconButton>
      </div>
      {row === null ? (
        <Hint>It has nothing {rangeWords}.</Hint>
      ) : (
        <>
          {texts.map((column) => {
            const text = formatCell(column.format, column.value(row), clock);
            return text === null ? null : (
              <Callout key={column.key}>
                {column.mono === true ? <span className="font-mono text-label">{text}</span> : text}
              </Callout>
            );
          })}
          <Facts
            facts={figures.map((column) => ({
              key: column.key,
              label: column.menuLabel ?? column.label,
              value: formatCell(column.format, column.value(row), clock) ?? (
                <span className="text-faint">·</span>
              ),
              ...(column.muted === true ? { muted: true } : {}),
            }))}
          />
          {extra?.(row)}
        </>
      )}
    </div>
  );
};
