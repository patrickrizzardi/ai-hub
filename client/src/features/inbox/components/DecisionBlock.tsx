import type { LessonView } from '@shared/validation/Lesson';
import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FieldNone } from '@/components/ui/FieldTable';

import { kindWord, proposerName } from '../logic/present';
import type { Answered } from '../logic/waiting';
import { askerName, cardRef, statusWord } from '../logic/waiting';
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

/** What became of a card the owner was asked about: how it was answered, and the note on a rejection. */
export const ApprovalDecision = ({ answered }: { readonly answered: Answered }): ReactElement => {
  const { asked, current, outcome, note } = answered;
  const who = askerName(asked);
  const ref = cardRef(asked);
  const when = <Ago iso={answered.at} />;
  return (
    <section
      aria-label="Decision"
      className="grid gap-2.5 rounded-control bg-surface px-3.5 py-3 ring-1 ring-line ring-inset"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-ui leading-[1.5] text-dim">
        {outcome === 'approved' ? (
          <>
            <Badge tone="ok">Approved</Badge>
            <span>
              You approved this {when}. {ref} is back in progress, and {who} has your approval.
            </span>
          </>
        ) : null}
        {outcome === 'rejected' ? (
          <>
            <Badge tone="crit">Rejected</Badge>
            <span>
              You rejected this {when}. {ref} is back in progress, and {who} has your note.
            </span>
          </>
        ) : null}
        {outcome === 'moved' ? (
          <>
            <Badge>Moved on</Badge>
            <span>
              {ref} is {statusWord(current.status).toLowerCase()} now. It was answered elsewhere{' '}
              {when}.
            </span>
          </>
        ) : null}
      </div>
      {outcome === 'rejected' && note !== null ? <OwnerNote note={note} /> : null}
    </section>
  );
};

/** What became of a lesson the owner dismissed: when, and the reason kept with it. */
export const LessonDecision = ({ lesson }: { readonly lesson: LessonView }): ReactElement => (
  <section
    aria-label="Decision"
    className="grid gap-2.5 rounded-control bg-surface px-3.5 py-3 ring-1 ring-line ring-inset"
  >
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-ui leading-[1.5] text-dim">
      <Badge tone="crit">Dismissed</Badge>
      <span>
        You dismissed this <Ago iso={lesson.updatedAt} />. It is archived with your reason and stays
        readable.
      </span>
    </div>
    {lesson.statusReason === null ? (
      <FieldNone>You left no reason.</FieldNone>
    ) : (
      <div>
        <span className="text-small font-medium text-dim">Your reason</span>
        <Quote className="mt-1">{lesson.statusReason}</Quote>
      </div>
    )}
  </section>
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
