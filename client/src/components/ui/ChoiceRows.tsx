import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';

import { cx } from '@/lib/cx';

export const textBoxClass =
  'w-full resize-y rounded-control border border-control-edge bg-bg px-2.5 py-[9px] font-sans text-body leading-normal text-fg placeholder:text-placeholder focus-visible:border-acc focus-visible:shadow-[0_0_0_2px_var(--color-acc-soft)] focus-visible:outline-none';

export const OptionRow = ({
  type,
  name,
  checked,
  onChange,
  controls,
  children,
}: {
  readonly type: 'radio' | 'checkbox';
  readonly name: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly controls?: string;
  readonly children: ReactElement | string;
}): ReactElement => (
  <label
    className={cx(
      'group relative flex min-h-[58px] cursor-pointer items-center gap-2.5 rounded-control border border-line bg-bg px-2.5 py-2 text-row leading-[1.35] text-fg',
      'hover:border-line-strong hover:bg-hover has-checked:border-acc-edge has-checked:bg-acc-tint',
      'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-acc',
      '@max-[480px]:min-h-[66px] @max-[480px]:text-body',
    )}
  >
    <input
      type={type}
      name={name}
      checked={checked}
      onChange={(event) => onChange(event.currentTarget.checked)}
      {...(controls === undefined ? {} : { 'aria-controls': controls })}
      className="pointer-events-none absolute m-0 size-px opacity-0"
    />
    <span
      aria-hidden="true"
      className={cx(
        'box-border grid size-4 flex-none place-items-center border-[1.5px] border-control-edge bg-surface',
        type === 'radio'
          ? 'rounded-round group-has-checked:border-acc'
          : 'rounded-chip group-has-checked:border-acc group-has-checked:bg-acc',
      )}
    >
      {type === 'radio' ? (
        <span className="hidden size-[7px] rounded-round bg-acc group-has-checked:block" />
      ) : (
        <span className="hidden h-2 w-1 -translate-y-px rotate-45 border-r-2 border-b-2 border-on-acc group-has-checked:block" />
      )}
    </span>
    <span className="min-w-0 flex-1">{children}</span>
  </label>
);

export const OtherOption = ({
  type,
  name,
  checked,
  onToggle,
  boxId,
  text,
  onText,
  onSubmit,
}: {
  readonly type: 'radio' | 'checkbox';
  readonly name: string;
  readonly checked: boolean;
  readonly onToggle: (checked: boolean) => void;
  readonly boxId: string;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly onSubmit: () => void;
}): ReactElement => {
  const box = useRef<HTMLTextAreaElement>(null);
  const wasChecked = useRef(false);
  useEffect(() => {
    if (checked && !wasChecked.current) {
      box.current?.focus();
    }
    wasChecked.current = checked;
  }, [checked]);
  const regionId = `${boxId}-region`;
  return (
    <>
      <OptionRow type={type} name={name} checked={checked} controls={regionId} onChange={onToggle}>
        <>
          Other <span className="ml-0.5 text-small text-dim">write your own</span>
        </>
      </OptionRow>
      <div id={regionId} hidden={!checked} className="grid gap-1.5 py-0.5 pl-9 @max-[480px]:pl-0">
        <label htmlFor={boxId} className="text-small leading-none font-medium text-dim">
          Your answer
        </label>
        <textarea
          ref={box}
          id={boxId}
          rows={2}
          placeholder="Type your answer"
          value={text}
          onChange={(event) => onText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              onSubmit();
            }
          }}
          className={cx(textBoxClass, 'min-h-16')}
        />
      </div>
    </>
  );
};
