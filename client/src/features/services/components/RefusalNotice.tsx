import type { ReactElement } from 'react';
import { Link } from 'react-router';

import type { ServicesRefusal } from '../logic/refusals';

/** A refusal that names no field, in a dialog's foot: the hub's message, then what to do next and where. */
export const RefusalNotice = ({ refusal }: { readonly refusal: ServicesRefusal }): ReactElement => (
  <span role="alert" className="text-small leading-[1.4] text-crit">
    {refusal.message}
    {refusal.next === null ? null : <> {refusal.next}</>}
    {refusal.link === null ? null : (
      <>
        {' '}
        <Link to={refusal.link.to} className="text-acc no-underline hover:text-acc-2">
          {refusal.link.label}
        </Link>
        .
      </>
    )}
  </span>
);
