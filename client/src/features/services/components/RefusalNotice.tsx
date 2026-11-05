import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { CodeBlock } from '@/components/ui/CodeBlock';

import type { ServicesRefusal } from '../logic/refusals';
import { sentence } from '../logic/refusals';

/**
 * A refusal that names no field, in a dialog's foot: the hub's message, then what to do next and
 * where; under it the database server's own line, small, and a failed start's last lines from the
 * container in the well Settings shows a failed instance's in.
 */
export const RefusalNotice = ({ refusal }: { readonly refusal: ServicesRefusal }): ReactElement => (
  <div role="alert" className="grid gap-2">
    <span className="text-small leading-[1.4] text-crit">
      {refusal.next === null ? refusal.message : `${sentence(refusal.message)} ${refusal.next}`}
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
    {refusal.detail === null ? null : (
      <span className="font-mono text-meta leading-[1.45] [overflow-wrap:anywhere] text-dim">
        {refusal.detail}
      </span>
    )}
    {refusal.reasons.length === 0 ? null : (
      <CodeBlock
        code={refusal.reasons.join('\n')}
        caption="Last lines from the container"
        copyIcon
      />
    )}
  </div>
);
