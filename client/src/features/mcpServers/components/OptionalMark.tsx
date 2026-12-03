import type { ReactElement } from 'react';

/** "(optional)" after a label, in the dim text colour (the faint one fails 4.5:1 on the dialog). */
export const OptionalMark = (): ReactElement => (
  <span className="ml-1.5 font-normal text-dim">(optional)</span>
);
