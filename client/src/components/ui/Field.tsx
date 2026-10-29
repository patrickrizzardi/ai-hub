import type { ReactElement, ReactNode } from 'react';
import { useId } from 'react';

interface FieldProps {
  readonly label: string;
  /** Receives the id to put on the control so the label names it. */
  readonly children: (controlId: string) => ReactNode;
  /** Right-aligned text beside the label, such as a count or an Expand toggle. */
  readonly aside?: ReactNode;
}

/** A label above one control; the mockup's `.fld`. Labels are sentence case. */
export const Field = ({ label, children, aside }: FieldProps): ReactElement => {
  const controlId = useId();
  return (
    <div className="grid gap-[7px]">
      <div className="flex items-center gap-2.5 text-label font-medium text-dim">
        <label htmlFor={controlId}>{label}</label>
        {aside === undefined ? null : <span className="ml-auto">{aside}</span>}
      </div>
      {children(controlId)}
    </div>
  );
};
