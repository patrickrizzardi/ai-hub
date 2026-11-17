import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/TextArea';
import { WaitPulse } from '@/components/ui/QuestionCard';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import { useQueryClient } from '@tanstack/react-query';

import { useDecideChange } from '../../inbox/api/queries';
import { swapAccessRequest } from '../api/cache';
import type { AccessRequest } from '../logic/accessRequest';
import {
  accessSwap,
  accessWords,
  approveEffect,
  approveLabel,
  askedInsteadWords,
  chatWaitUntil,
  grantedUntilOf,
} from '../logic/accessRequest';
import { endsLabel } from '../logic/grantClock';
import { untilWords } from '../logic/until';
import { GrantSwap } from './GrantSwap';
import { useUntilDraft } from './useUntilDraft';

const cardLook = 'ml-6 grid min-w-0 rounded-control border max-sm:ml-0';
const headLook =
  'flex flex-wrap items-center gap-2 px-3 pt-2.5 font-mono text-micro leading-none font-medium tracking-[0.06em] uppercase';
const fromLook = 'font-sans text-small font-normal tracking-[0.02em] text-dim normal-case';
const linkLook = 'text-acc underline decoration-acc-dash underline-offset-2';

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** A decided or moved card folds to one line, as an answered question does: what happened, then what it was. */
const FoldedCard = ({
  request,
  mark,
  word,
  tone,
  at,
  children,
}: {
  readonly request: AccessRequest;
  readonly mark: string;
  readonly word: string;
  readonly tone: 'ok' | 'crit' | 'warn' | 'dim';
  readonly at: string;
  readonly children: ReactElement | string;
}): ReactElement => (
  <article
    id={`access-request-${request.id}`}
    aria-label={`${request.proposed.agentName}’s SSH access request: ${word}`}
    className={cx(cardLook, tone === 'warn' ? 'border-warn-hair' : 'border-line')}
  >
    <div className={headLook}>
      <span className="inline-flex items-center gap-[7px] text-dim">
        <span
          aria-hidden="true"
          className={cx(
            tone === 'ok' && 'text-ok',
            tone === 'crit' && 'text-crit',
            tone === 'warn' && 'text-warn',
          )}
        >
          {mark}
        </span>
        {word}
      </span>
      <span className={fromLook}>{request.proposed.agentName} asked</span>
      <span className="ml-auto text-dim">{accessWords(request.proposed.level)}</span>
      <time dateTime={at} className="font-mono text-micro tracking-normal text-dim normal-case">
        {clock(at)}
      </time>
    </div>
    <div className="px-3 pt-1.5 pb-2.5 text-row leading-normal text-fg">
      <span className="mr-1.5 text-small text-dim">{request.proposed.name}.</span>
      {children}
    </div>
  </article>
);

/** The request in one line of what became of it, by status; a pending one that left the chat reads "In your Inbox". */
const FoldedState = ({
  request,
  now,
}: {
  readonly request: AccessRequest;
  readonly now: number;
}): ReactElement | null => {
  const { status, proposed } = request;
  const at = request.decidedAt ?? request.createdAt;
  if (status === 'approved') {
    const decided = Date.parse(at);
    const granted = grantedUntilOf(proposed);
    const asked = askedInsteadWords(proposed);
    const ends =
      granted.kind === 'hours' ? endsLabel(decided + granted.hours * 3_600_000, now) : null;
    return (
      <FoldedCard request={request} mark="✓" word="Approved" tone="ok" at={at}>
        <>
          You granted {accessWords(proposed.level)}
          {` ${untilWords(granted)}`}
          {asked === null ? '' : ` (it asked for ${asked})`}
          {ends === null ? '' : `, ends ${ends}`}
          {proposed.atRequest.base.kind === null
            ? ', then no access again. '
            : ', then back to its base access. '}
          <Link to={`/library?tab=tools`} className={linkLook}>
            Tools tab
          </Link>
        </>
      </FoldedCard>
    );
  }
  if (status === 'rejected') {
    return (
      <FoldedCard request={request} mark="✕" word="Rejected" tone="crit" at={at}>
        <>
          It keeps what it had. {request.decisionNote === null ? 'No note.' : null}
          {request.decisionNote === null ? null : (
            <blockquote className="m-0 mt-1.5 border-l-2 border-line-strong pl-3 text-label text-prose">
              <span className="block text-small text-dim">Your note</span>
              {request.decisionNote}
            </blockquote>
          )}
        </>
      </FoldedCard>
    );
  }
  if (status === 'replaced') {
    return (
      <FoldedCard request={request} mark="⇄" word="Replaced" tone="dim" at={at}>
        <>
          <span className="text-dim">Replaced by a newer request.</span>{' '}
          {request.replacedById === null ? null : (
            <a href={`#access-request-${request.replacedById}`} className={linkLook}>
              Go to it
            </a>
          )}
        </>
      </FoldedCard>
    );
  }
  if (status === 'withdrawn') {
    return (
      <FoldedCard request={request} mark="⊘" word="Withdrawn" tone="dim" at={at}>
        <span className="text-dim">
          {request.decisionNote ?? 'Withdrawn.'} Nothing was granted.
        </span>
      </FoldedCard>
    );
  }
  return (
    <FoldedCard request={request} mark="↗" word="In your Inbox" tone="dim" at={request.createdAt}>
      <>
        <span className="text-dim">
          Not answered in 15 min, so {proposed.agentName} went on without it. The request still
          waits.
        </span>{' '}
        <Link to="/inbox" className={linkLook}>
          Decide in Inbox
        </Link>
      </>
    </FoldedCard>
  );
};

/**
 * An agent's SSH access request, in the chat of the session that Chief talks to directly (4a, 4b).
 * Open while the asking call waits (15 minutes): "Waiting on you", the grant as the title, the
 * agent's reason, the grant swap, and Reject (with an optional note) and the solid Approve that
 * names the exact grant. Decided, replaced, withdrawn or moved to the Inbox it folds to one line.
 * The hub is the authority: a refused approval answers 409 and the card stays open with its words.
 */
export const AccessRequestCard = ({
  request,
}: {
  readonly request: AccessRequest;
}): ReactElement | null => {
  const now = useNow();
  const client = useQueryClient();
  const decide = useDecideChange();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const draft = useUntilDraft(request.status);
  const waitUntil = chatWaitUntil(request);
  // a request whose chat wait has run out reads as moved to the Inbox, whatever the last read said
  const inChat = request.inChat && (waitUntil === null || waitUntil > now);
  if (request.status !== 'pending' || !inChat) {
    return <FoldedState request={request} now={now} />;
  }
  const { proposed, current } = request;
  const until = draft.edited ?? proposed.until;
  const swap = current === null ? null : accessSwap(current, until, now);
  const run = (how: 'approve' | 'reject'): void => {
    const trimmed = note.trim();
    decide.mutate(
      {
        id: request.id,
        how,
        ...(how === 'reject' && trimmed !== '' ? { note: trimmed } : {}),
        ...(how === 'approve' && draft.edited !== undefined ? { until: draft.edited } : {}),
      },
      {
        onSuccess: (detail) => {
          if (detail.kind === 'sshAccess') {
            swapAccessRequest(client, detail);
          }
          setRejecting(false);
          setNote('');
        },
      },
    );
  };
  const busy = decide.isPending;
  const wait =
    waitUntil === null
      ? ''
      : ` If you don’t answer by ${clock(new Date(waitUntil).toISOString())}, this moves to your Inbox and ${proposed.agentName} goes on without it.`;
  const approving = busy && decide.variables.how === 'approve';
  const statusLine = (): string => {
    if (approving) {
      return 'Granting SSH access…';
    }
    if (rejecting) {
      return `${proposed.agentName} reads the note and carries on without the access.`;
    }
    const effect = swap === null ? '' : approveEffect(swap, until, proposed.level);
    return `${effect} You can revoke it any time on ${proposed.agentName}’s Tools tab.${wait}`;
  };
  return (
    <article
      id={`access-request-${request.id}`}
      aria-label={`${proposed.agentName} asks for SSH access`}
      className={cx(cardLook, 'border-acc-hair bg-surface')}
    >
      <div className={headLook}>
        <span className="inline-flex items-center gap-[7px] text-acc">
          <WaitPulse />
          Waiting on you
        </span>
        <span className={fromLook}>{proposed.agentName} asks</span>
        <span className="ml-auto text-dim">{accessWords(proposed.level)}</span>
      </div>
      <h4 className="m-0 px-3 pt-2 text-body leading-[1.45] font-medium text-fg">
        {proposed.name}
      </h4>
      <p className="m-0 px-3 pt-1 text-ui leading-normal text-prose">
        <span className="text-dim">Reason:</span> {request.reason}
      </p>
      {rejecting ? (
        <div className="grid gap-2 px-3 pt-2.5 pb-3">
          <label className="grid gap-1.5 text-label font-medium text-dim">
            Note for {proposed.agentName} (optional)
            <TextArea
              prose
              minHeight={64}
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={`What should ${proposed.agentName} do instead?`}
            />
          </label>
        </div>
      ) : null}
      {!rejecting && swap !== null ? (
        <div className="grid gap-2.5 px-3 pt-2.5 pb-3">
          <GrantSwap
            swap={swap}
            until={until}
            now={now}
            edit={{
              edited: draft.edited !== undefined,
              onEdit: draft.edit,
              onRestore: draft.restore,
            }}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5 border-t border-line px-3 py-2.5 max-sm:[&_button]:min-h-11">
        {decide.isError ? (
          <span role="alert" className="min-w-[220px] flex-1 text-small leading-[1.4] text-warn">
            ▲ Not approved: {describeFailure(decide.error).message} Nothing changed.
          </span>
        ) : (
          <span role="status" className="min-w-[220px] flex-1 text-small leading-[1.4] text-dim">
            {statusLine()}
          </span>
        )}
        {rejecting ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => run('reject')}>
              Send rejection
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                decide.reset();
                setRejecting(true);
              }}
            >
              Reject
            </Button>
            <Button disabled={busy || request.stale} onClick={() => run('approve')}>
              {approving ? 'Approving…' : approveLabel(until, proposed.level)}
            </Button>
          </>
        )}
      </div>
    </article>
  );
};
