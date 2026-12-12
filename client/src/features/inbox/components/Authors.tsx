import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { authorName, authorNames } from '../logic/present';
import { Ago, linkClass, Quote, Section } from './DetailParts';

/**
 * The reasons on a request: one quote for a request one agent wrote, and for a folded request (several
 * agents wrote to the one card) each author with their own reason, oldest first.
 */
export const Authors = ({ detail }: { readonly detail: LibraryChangeDetail }): ReactElement => {
  if (detail.authors.length <= 1) {
    return (
      <Section title={`Reason from ${authorNames(detail)}`} label="Reason">
        <Quote>{detail.reason}</Quote>
      </Section>
    );
  }
  return (
    <Section title={`Reasons from ${authorNames(detail)}`} label="Reasons">
      <ul className="m-0 grid list-none gap-3.5 p-0">
        {detail.authors.map((author) => (
          <li
            key={`${author.sessionId ?? author.agentId}-${author.createdAt}`}
            className="grid gap-1"
          >
            <span className="text-ui text-dim">
              <b className="font-semibold text-fg">{authorName(detail.kind, author)}</b>{' '}
              <Ago iso={author.createdAt} />
              {author.sessionId === null ? null : (
                <>
                  {' · '}
                  <Link to={`/sessions?id=${author.sessionId}`} className={linkClass}>
                    from session
                  </Link>
                </>
              )}
            </span>
            <Quote>{author.reason}</Quote>
          </li>
        ))}
      </ul>
    </Section>
  );
};
