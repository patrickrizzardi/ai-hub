import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

interface ChoiceRowProps {
  readonly name: string;
  readonly value: string;
  readonly checked: boolean;
  readonly onChoose: (value: string) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly warn?: boolean;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly unavailable?: boolean;
  readonly children?: ReactNode;
}

const rowLook = (checked: boolean, warn: boolean, unavailable: boolean): string => {
  if (unavailable) return 'border-dashed border-line-strong bg-transparent';
  if (!checked) return 'border-line-strong bg-surface';
  return warn ? 'border-warn-edge bg-warn-wash' : 'border-acc-edge bg-acc-soft';
};

export const ChoiceRow = ({
  name,
  value,
  checked,
  onChoose,
  title,
  description,
  warn = false,
  disabled = false,
  compact = false,
  unavailable = false,
  children,
}: ChoiceRowProps): ReactElement => (
  <div
    className={cx(
      'rounded-control border has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-acc',
      rowLook(checked, warn, unavailable),
    )}
  >
    <label
      className={cx(
        'relative flex items-start gap-2.5 px-2.5 max-sm:min-h-11 max-sm:items-center',
        compact ? 'items-center py-1.5' : 'py-[9px]',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChoose(value)}
        className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className={cx(
          'mt-px grid size-4 flex-none place-items-center rounded-round border-[1.5px] after:size-2 after:rounded-round after:content-[""]',
          unavailable ? 'border-faint' : 'border-control-edge',
          warn
            ? 'peer-checked:border-warn peer-checked:after:bg-warn'
            : 'peer-checked:border-acc peer-checked:after:bg-acc',
          compact && 'mt-0',
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cx('flex items-center gap-1.5 text-ui font-medium', unavailable && 'text-dim')}
        >
          {title}
        </span>
        {description === undefined ? null : (
          <span className="mt-0.5 block text-small leading-snug font-normal text-dim">
            {description}
          </span>
        )}
      </span>
    </label>
    {children === undefined ? null : <div className="px-2.5 pb-[9px] pl-[38px]">{children}</div>}
  </div>
);
