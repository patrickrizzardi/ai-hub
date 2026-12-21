import type { KeyboardEvent, ReactElement } from 'react';
import { useState } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { fieldSurface } from './TextInput';

interface ChipInputProps {
  readonly values: ReadonlyArray<string>;
  readonly onValuesChange: (values: Array<string>) => void;
  readonly placeholder?: string;
  readonly id?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly isInvalid?: (value: string) => boolean;
  readonly plain?: boolean;
  readonly 'aria-describedby'?: string;
}

/**
 * Free-typed values as chips, such as a rule's glob patterns: Enter keeps what was typed, the
 * chip's cross removes it, and Backspace in an empty box removes the last one. A value already in
 * the list is not added twice. Values are code-like, so they set in the mono face.
 */
const chipFill = (plain: boolean, invalid: boolean): string => {
  if (invalid) return 'bg-crit-soft ring-1 ring-crit-edge ring-inset';
  return plain ? 'bg-surface-3' : 'bg-surface-2';
};

export const ChipInput = ({
  values,
  onValuesChange,
  placeholder,
  className,
  isInvalid,
  plain = false,
  ...rest
}: ChipInputProps): ReactElement => {
  const [draft, setDraft] = useState('');
  const keep = (): void => {
    const value = draft.trim();
    if (value !== '' && !values.includes(value)) {
      onValuesChange([...values, value]);
    }
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      keep();
    } else if (event.key === 'Backspace' && draft === '' && values.length > 0) {
      onValuesChange(values.slice(0, -1));
    }
  };
  return (
    <div
      className={cx(
        fieldSurface,
        'flex min-h-9 flex-1 flex-wrap items-center gap-1.5 px-2 py-1.5',
        className,
      )}
    >
      {values.map((value) => (
        <span
          key={value}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-chip text-small leading-none font-medium',
            plain
              ? 'max-w-full py-[3px] pr-1 pl-[7px] text-fg'
              : 'px-[9px] py-[5px] font-mono text-acc-2',
            chipFill(plain, isInvalid?.(value) === true),
          )}
        >
          <span className="[overflow-wrap:anywhere]">{value}</span>
          <button
            type="button"
            aria-label={`Remove ${value}`}
            onClick={() => onValuesChange(values.filter((other) => other !== value))}
            className="grid place-items-center border-0 bg-transparent p-0 text-faint hover:text-fg"
          >
            <Icon name="close" size={11} />
          </button>
        </span>
      ))}
      <input
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={keep}
        className="min-w-[120px] flex-1 border-0 bg-transparent px-1 py-0.5 text-ui leading-normal text-fg outline-none placeholder:text-placeholder"
        {...rest}
      />
    </div>
  );
};
