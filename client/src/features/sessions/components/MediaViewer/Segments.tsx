import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

export interface SegmentOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly count?: number | string;
  readonly busy?: boolean;
}

export const Segments = <Value extends string>({
  label,
  options,
  value,
  onChange,
  fill = false,
}: {
  readonly label: string;
  readonly options: ReadonlyArray<SegmentOption<Value>>;
  readonly value: Value;
  readonly onChange: (next: Value) => void;
  readonly fill?: boolean;
}): ReactElement => (
  <div
    role="group"
    aria-label={label}
    className={cx(
      'inline-flex rounded-control bg-bg p-0.5 ring-1 ring-line ring-inset',
      fill && '@max-[600px]:grid @max-[600px]:w-full @max-[600px]:grid-cols-4',
    )}
  >
    {options.map((option) => {
      const selected = option.value === value;
      return (
        <button
          type="button"
          key={option.value}
          aria-pressed={selected}
          aria-busy={option.busy === true ? true : undefined}
          onClick={() => onChange(option.value)}
          className={cx(
            'relative inline-flex h-[26px] items-center gap-1 rounded-chip border-0 px-2.5 text-small leading-none font-medium whitespace-nowrap',
            '@max-[600px]:h-10 @max-[600px]:justify-center @max-[600px]:px-1.5',
            selected
              ? "bg-surface-2 text-fg ring-1 ring-line-strong ring-inset after:absolute after:inset-x-2 after:bottom-0.5 after:h-0.5 after:rounded-[1px] after:bg-acc after:content-['']"
              : 'bg-transparent text-dim hover:text-fg',
          )}
        >
          {option.label}
          {option.count === undefined ? null : (
            <span className={cx('font-mono', selected ? 'text-dim' : 'text-faint')}>
              {option.count}
            </span>
          )}
        </button>
      );
    })}
  </div>
);
