import type { ReactElement, ReactNode } from 'react';
import { useId } from 'react';

import { Tooltip } from './Tooltip';

interface FieldProps {
  readonly label: string;
  /** Receives the id to put on the control so the label names it. */
  readonly children: (controlId: string) => ReactNode;
  /** Right-aligned text beside the label, such as a count or an Expand toggle. */
  readonly aside?: ReactNode;
  /** What the field means, for a label that could be read two ways (such as "Roles"). */
  readonly labelTip?: string;
  /** A field that may be left empty: a faint "optional" follows the label. */
  readonly optional?: boolean;
}

/** A label above one control; the mockup's `.fld`. Labels are sentence case. */
export const Field = ({
  label,
  children,
  aside,
  labelTip,
  optional = false,
}: FieldProps): ReactElement => {
  const controlId = useId();
  const text = (
    <>
      {label}
      {optional ? <span className="ml-1 font-normal text-faint">optional</span> : null}
    </>
  );
  return (
    <div className="grid content-start gap-[7px]">
      <div className="flex items-center gap-2.5 text-label font-medium text-dim">
        {labelTip === undefined ? (
          <label htmlFor={controlId}>{text}</label>
        ) : (
          <Tooltip content={labelTip}>
            <label htmlFor={controlId} className="cursor-help">
              {text}
            </label>
          </Tooltip>
        )}
        {aside === undefined ? null : <span className="ml-auto">{aside}</span>}
      </div>
      {children(controlId)}
    </div>
  );
};
