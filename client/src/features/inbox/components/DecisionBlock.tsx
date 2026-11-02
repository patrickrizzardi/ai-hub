import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FieldNone } from '@/components/ui/FieldTable';

import { kindWord, proposerName } from '../logic/present';
import { Ago, linkClass, Quote } from './DetailParts';

/** The owner's reason for a rejection, or that there was none. */
const OwnerNote = ({ note }: { readonly note: string | null }): ReactElement =>
  note === null ? (
    <FieldNone>You left no note.</FieldNone>
  ) : (
    <div>
      <span className="text-small font-medium text-dim">Your note</span>
      <Quote className="mt-1">{note}</Quote>
    </div>
  );

interface DecisionBlockProps {
  readonly detail: LibraryChangeDetail;
  /** Opens the request that replaced this one. */
  readonly onOpen: (id: number) => void;
}

/** What became of a decided request: who decided it and when, and the owner's note on a rejection. */
export const DecisionBlock = ({ detail, onOpen }: DecisionBlockProps): ReactElement => {
  const who = proposerName(detail);
  const when = detail.decidedAt === null ? null : <Ago iso={detail.decidedAt} />;
  const { status, replacedById, decisionNote } = detail;
  return (
    <section
      aria-label="Decision"
      className="grid gap-2.5 rounded-control bg-surface px-3.5 py-3 ring-1 ring-line ring-inset"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-ui text-dim">
        {status === 'approved' ? (
          <>
            <Badge tone="ok">Approved</Badge>
            <span>You approved this {when}. It is applied.</span>
          </>
        ) : null}
        {status === 'rejected' ? (
          <>
            <Badge tone="crit">Rejected</Badge>
            <span>
              You rejected this {when}.{decisionNote === null ? '' : ` ${who} has read your note.`}
            </span>
          </>
        ) : null}
        {status === 'replaced' ? (
          <>
            <Badge>Replaced</Badge>
            {replacedById === null ? (
              <span>
                A newer change from {who} replaced this one {when}.
              </span>
            ) : (
              <span>
                <button
                  type="button"
                  onClick={() => onOpen(replacedById)}
                  className={`${linkClass} border-0 bg-transparent p-0`}
                >
                  Replaced by change {replacedById}
                </button>
                . {who} proposed a newer {kindWord(detail.kind)} change {when}.
              </span>
            )}
          </>
        ) : null}
      </div>
      {status === 'rejected' ? <OwnerNote note={decisionNote} /> : null}
    </section>
  );
};
