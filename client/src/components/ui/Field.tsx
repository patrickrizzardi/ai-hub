import type { ReactElement, ReactNode } from 'react';
import { useId } from 'react';

import { cx } from '@/lib/cx';

import { Tooltip } from './Tooltip';

interface FieldProps {
  readonly label: ReactNode;
  readonly children: (controlId: string) => ReactNode;
  readonly aside?: ReactNode;
  readonly asideBelowOnPhone?: boolean;
  readonly labelTip?: string;
  readonly optional?: boolean;
  readonly group?: boolean;
}

export const Field = ({
  label,
  children,
  aside,
  asideBelowOnPhone = false,
  labelTip,
  optional = false,
  group = false,
}: FieldProps): ReactElement => {
  const controlId = useId();
  const labelId = useId();
  const text = (
    <>
      {label}
      {optional ? <span className="ml-1 font-normal text-faint">optional</span> : null}
    </>
  );
  if (group) {
    return (
      <div role="group" aria-labelledby={labelId} className="grid content-start gap-[7px]">
        <div className="flex items-center gap-2.5 text-label font-medium text-dim">
          <span id={labelId}>{text}</span>
          {aside === undefined ? null : <span className="ml-auto">{aside}</span>}
        </div>
        {children(controlId)}
      </div>
    );
  }
  return (
    <div className="grid content-start gap-[7px]">
      <div
        className={cx(
          'flex items-center gap-2.5 text-label font-medium text-dim',
          asideBelowOnPhone && 'max-sm:flex-wrap max-sm:gap-y-1',
        )}
      >
        {labelTip === undefined ? (
          <label htmlFor={controlId}>{text}</label>
        ) : (
          <Tooltip content={labelTip}>
            <label htmlFor={controlId} className="cursor-help">
              {text}
            </label>
          </Tooltip>
        )}
        {aside === undefined ? null : (
          <span className={cx('ml-auto', asideBelowOnPhone && 'max-sm:ml-0 max-sm:basis-full')}>
            {aside}
          </span>
        )}
      </div>
      {children(controlId)}
    </div>
  );
};
