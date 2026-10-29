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
}

/** A label above one control; the mockup's `.fld`. Labels are sentence case. */
export const Field = ({ label, children, aside, labelTip }: FieldProps): ReactElement => {
  const controlId = useId();
  return (
    <div className="grid gap-[7px]">
      <div className="flex items-center gap-2.5 text-label font-medium text-dim">
        {labelTip === undefined ? (
          <label htmlFor={controlId}>{label}</label>
        ) : (
          <Tooltip content={labelTip}>
            <label htmlFor={controlId} className="cursor-help">
              {label}
            </label>
          </Tooltip>
        )}
        {aside === undefined ? null : <span className="ml-auto">{aside}</span>}
      </div>
      {children(controlId)}
    </div>
  );
};
