import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FieldNone } from '@/components/ui/FieldTable';

import type { AccessRequest } from '../../hostAccess/logic/accessRequest';
import {
  accessWords,
  askedInsteadWords,
  grantedUntilOf,
} from '../../hostAccess/logic/accessRequest';
import { endsLabel } from '../../hostAccess/logic/grantClock';
import { untilWords } from '../../hostAccess/logic/until';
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

interface DecisionBlockProps {
  readonly detail: LibraryChangeDetail;
  /** Opens the request that replaced this one. */
  readonly onOpen: (id: number) => void;
}

/** What an approval gave: the hours from the approval, and that the agent returns to what it held. */
const ApprovedAccess = ({ detail }: { readonly detail: AccessRequest }): ReactElement => {
  const { agentName, atRequest, level } = detail.proposed;
  const granted = grantedUntilOf(detail.proposed);
  const asked = askedInsteadWords(detail.proposed);
  const span = untilWords(granted);
  const decided = detail.decidedAt === null ? null : Date.parse(detail.decidedAt);
  const ends =
    granted.kind !== 'hours' || decided === null
      ? null
      : endsLabel(decided + granted.hours * 3_600_000, decided);
  return (
    <>
      {agentName} holds{' '}
      <b className="font-medium text-fg">
        {accessWords(level)} {span}
      </b>
      {ends === null ? '' : `, ending ${ends}`}
      {asked === null ? '' : ` (it asked for ${asked})`}.{' '}
      {atRequest.base.kind === null
        ? 'Then it has no access again.'
        : 'Then it returns to its base access.'}
    </>
  );
};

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
            <span>
              You approved this {when}.{' '}
              {detail.kind === 'sshAccess' ? <ApprovedAccess detail={detail} /> : 'It is applied.'}
            </span>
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
        {status === 'withdrawn' ? (
          <>
            <Badge>Withdrawn</Badge>
            <span>
              This request was withdrawn {when}
              {decisionNote === null ? '.' : `: ${decisionNote}`} Nothing was granted.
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
