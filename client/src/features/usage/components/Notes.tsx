import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';

/** A line standing where a list or panel would be: why it is empty, or why it could not be read. */
export const Note = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 px-[18px] py-10 text-center text-ui text-dim">{children}</p>
);

export const Loading = ({ label }: { readonly label: string }): ReactElement => (
  <div className="grid place-items-center py-10">
    <Spinner label={label} />
  </div>
);
