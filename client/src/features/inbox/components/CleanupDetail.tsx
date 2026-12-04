import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { useAgents, useProjects, useRoles } from '../../library/api/queries';
import { cleanupRefusal, useDecideCleanup } from '../../notes/api/cleanups';
import { useNotes } from '../../notes/api/queries';
import type { NoteCleanup } from '../../notes/api/types';
import { BudgetStrip } from '../../notes/components/BudgetStrip';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { carsOf, stripScale } from '../../notes/logic/budget';
import type { Names } from '../../notes/logic/names';
import { makeNames } from '../../notes/logic/names';
import {
  budgetLimitText,
  carsAfter,
  changedSentence,
  changeCount,
  noteCount,
  notesNamed,
  touchedCount,
  touchedIds,
} from '../logic/cleanup';
import { ChangeBlock } from './CleanupChanges';
import { Ago, DetailHeader, linkClass, Quote } from './DetailParts';

const actionButton = 'max-[760px]:flex-1 max-[760px]:py-[13px]';

const whereWords = (cleanup: NoteCleanup, names: Names): string =>
  cleanup.projectId === null ? 'with no project' : `in ${names.project(cleanup.projectId)}`;

const Fact = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <>
    <dt className="text-dim">{label}</dt>
    <dd className="m-0 text-prose">{children}</dd>
  </>
);

/** Before and After: the always-on use as strips, with the hub's own used / budget beside each. */
const BeforeAfter = ({
  cleanup,
  names,
}: {
  readonly cleanup: NoteCleanup;
  readonly names: Names;
}): ReactElement | null => {
  const notes = useNotes();
  const agents = useAgents().data;
  const { budget } = cleanup;
  const agent = agents?.find((one) => one.id === cleanup.agentId);
  if (budget === null) {
    return null;
  }
  const heading = `Always-on use, ${names.agent(cleanup.agentId)} ${whereWords(cleanup, names)}`;
  if (notes.isError) {
    return (
      <Banner tone="warn" role="alert">
        <b>The notes did not load.</b> {describeFailure(notes.error).message} The strips need them;
        the figures are {budget.before} now and {budget.after} after{' '}
        {budgetLimitText(budget.tokens)}.
      </Banner>
    );
  }
  if (notes.data === undefined || agent === undefined) {
    return null;
  }
  const before = carsOf(notes.data, agent, cleanup.projectId, budget.tokens);
  const after = carsAfter(before, cleanup, budget.tokens, agent);
  const scale = stripScale(budget.tokens, Math.max(budget.before, budget.after));
  const row = (label: string, cars: typeof before, used: number): ReactElement => (
    <div className="grid grid-cols-[48px_minmax(0,1fr)_96px] items-center gap-3 max-[760px]:grid-cols-[minmax(0,1fr)_auto] max-[760px]:gap-y-1">
      <span className="text-ui text-dim">{label}</span>
      <span className="max-[760px]:order-3 max-[760px]:col-span-2">
        <BudgetStrip
          cars={cars}
          budgetTokens={budget.tokens}
          usedTokens={used}
          scale={scale}
          names={names}
        />
      </span>
      <span className="text-right font-mono text-ui">
        {budget.tokens > 0 ? `${used} / ${budget.tokens}` : `${used}`}
      </span>
    </div>
  );
  return (
    <section
      aria-label={heading}
      className="grid gap-3.5 rounded-control px-4 pt-3.5 pb-4 ring-1 ring-line ring-inset"
    >
      <h2 className="m-0 font-mono text-small tracking-[0.06em] text-dim uppercase">{heading}</h2>
      {row('Now', before, budget.before)}
      {row('After', after, budget.after)}
    </section>
  );
};

interface FooterProps {
  readonly cleanup: NoteCleanup;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
}

/** Approve and Reject, pinned under a proposal that waits. Reject opens the chat with the session. */
const Footer = ({ cleanup, stale, busy, onApprove, onReject }: FooterProps): ReactElement => {
  const count = cleanup.changes.length;
  const hint = stale
    ? 'Reject opens a chat with the session, so it can propose again.'
    : `Approve applies ${count === 1 ? 'the change' : `all ${count} at once`}. Reject opens a chat with the session to say why.`;
  return (
    <footer className="flex flex-none items-center justify-end gap-2 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
      <span id="cleanup-hint" className="flex-1 text-label text-dim max-[760px]:hidden">
        {hint}
      </span>
      <Button variant="secondary" disabled={busy} onClick={onReject} className={actionButton}>
        <Icon name="chat" size={14} />
        Reject
      </Button>
      <Button
        disabled={busy || stale}
        title={stale ? 'A note changed since the proposal' : undefined}
        aria-describedby="cleanup-hint"
        onClick={onApprove}
        className={cx(
          actionButton,
          'disabled:bg-surface-2 disabled:text-dim disabled:opacity-100! disabled:ring-1 disabled:ring-line disabled:ring-inset',
        )}
      >
        {busy ? 'Working…' : 'Approve'}
      </Button>
    </footer>
  );
};

/** What became of a decided proposal, in one line under its tags. */
const Outcome = ({
  cleanup,
  agent,
}: {
  readonly cleanup: NoteCleanup;
  readonly agent: string;
}): ReactElement | null => {
  if (cleanup.status === 'approved') {
    return (
      <Banner tone="ok" role="status">
        <b>
          Approved
          {cleanup.decidedAt === null ? (
            ''
          ) : (
            <>
              {' '}
              <Ago iso={cleanup.decidedAt} />
            </>
          )}
          .
        </b>{' '}
        The {changeCount(cleanup.changes.length)} {cleanup.changes.length === 1 ? 'was' : 'were'}{' '}
        applied together.{' '}
        {cleanup.budget === null
          ? ''
          : `${agent} is at ${cleanup.budget.after} ${budgetLimitText(cleanup.budget.tokens)}. `}
        The session was told.
      </Banner>
    );
  }
  if (cleanup.status === 'rejected') {
    return (
      <Banner tone="neutral" role="status">
        <b>
          Rejected
          {cleanup.decidedAt === null ? (
            ''
          ) : (
            <>
              {' '}
              <Ago iso={cleanup.decidedAt} />
            </>
          )}
          .
        </b>{' '}
        No note was changed. The chat with the session is open to say what to change.
      </Banner>
    );
  }
  return null;
};

interface CleanupDetailProps {
  readonly cleanup: NoteCleanup;
  readonly focusTitle: boolean;
  readonly onBack: () => void;
  /** The owner decided this proposal, so the list's Decided group should be showing it. */
  readonly onDecided: () => void;
}

/**
 * A notes cleanup proposal (docs/mockups/notes.html, Inbox item; card #239): the session's reason,
 * what approving asks, the always-on use before and after, and each change as a block. It is
 * approved or rejected whole. A note that changed since the proposal makes the hub refuse the
 * approval; the page shows it from `staleNoteIds` before the owner presses, and from the refusal's
 * 409 after. Reject opens the chat with the cleanup session. The parent keys it by cleanup.
 */
export const CleanupDetail = ({
  cleanup,
  focusTitle,
  onBack,
  onDecided,
}: CleanupDetailProps): ReactElement => {
  const decide = useDecideCleanup();
  const navigate = useNavigate();
  const agents = useAgents().data;
  const names = makeNames(agents, useProjects().data, useRoles().data);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (focusTitle) {
      titleRef.current?.focus();
    }
  }, [focusTitle]);

  const agent = names.agent(cleanup.agentId);
  const open = cleanup.status === 'open';
  const stale = open && cleanup.staleNoteIds.length > 0;
  const refused = cleanup.status === 'refused';
  const changedNotes = notesNamed(cleanup, cleanup.staleNoteIds);
  const sharedTouched = cleanup.notes.filter((note) => note.exists && note.share !== 'none').length;
  const proposed = cleanup.proposedAt ?? cleanup.createdAt;

  const send = (how: 'approve' | 'reject'): void => {
    setProblem(null);
    decide.mutate(
      { id: cleanup.id, how, proposedAt: cleanup.proposedAt },
      {
        onSuccess: (decided) => {
          onDecided();
          if (how === 'reject') {
            inBackground(Promise.resolve(navigate(sessionPath(decided.sessionId))));
            return;
          }
          if (bodyRef.current !== null) {
            bodyRef.current.scrollTop = 0;
          }
          titleRef.current?.focus();
        },
        onError: (error) => {
          // a refusal is in the cache already, as the cleanup's own status; the banner shows it
          // the refusal takes the buttons away, so focus moves to the title before they unmount
          if (cleanupRefusal(error) !== null) {
            onDecided();
            if (bodyRef.current !== null) {
              bodyRef.current.scrollTop = 0;
            }
            titleRef.current?.focus();
            return;
          }
          setProblem(describeFailure(error).message);
        },
      },
    );
  };

  return (
    <>
      <DetailHeader
        titleRef={titleRef}
        onBack={onBack}
        title={`Cleanup of ${agent}’s always-on notes ${whereWords(cleanup, names)}`}
        ownId={<ItemId kind="cleanup" id={cleanup.id} />}
        tags={
          <>
            <KindTag kind="cleanup" />
            {stale ? <Badge tone="warn">Stale</Badge> : null}
            {cleanup.status === 'approved' ? <Badge tone="ok">Approved</Badge> : null}
            {cleanup.status === 'rejected' ? <Badge tone="crit">Rejected</Badge> : null}
            {refused ? <Badge tone="crit">Refused</Badge> : null}
          </>
        }
        meta={
          <>
            From {agent} · cleanup session{' '}
            <Link to={sessionPath(cleanup.sessionId)} className={linkClass}>
              {cleanup.sessionId.slice(0, 4)}
            </Link>{' '}
            · <Ago iso={proposed} /> · {changeCount(cleanup.changes.length)}
          </>
        }
      />
      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 content-start gap-[22px] overflow-auto px-5 pt-[18px] pb-7 max-[760px]:gap-5 max-[760px]:px-4 max-[760px]:pt-4 max-[760px]:pb-6"
      >
        <Outcome cleanup={cleanup} agent={agent} />
        {stale || refused ? (
          <Banner tone="crit" role="alert">
            <b>Can’t be approved: a note changed since the proposal.</b>{' '}
            {changedSentence(
              cleanup,
              changedNotes.map((note) => note.title),
            )}{' '}
            Nothing was changed. {refused ? 'Open the session' : 'Reject it'}, and it can propose
            again from the notes as they are now.
          </Banner>
        ) : null}
        {problem === null ? null : (
          <Banner tone="warn" role="alert">
            {problem}
          </Banner>
        )}
        {cleanup.summary === null ? null : <Quote>“{cleanup.summary}”</Quote>}
        <dl className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-control px-4 py-3 text-ui leading-normal ring-1 ring-line ring-inset max-[760px]:grid-cols-1 max-[760px]:gap-y-0.5">
          <Fact label="Asks">
            Change {noteCount(touchedCount(cleanup))} of {agent}’s {whereWords(cleanup, names)}
            {sharedTouched === 0 ? '' : `, ${sharedTouched} of them shared (below)`}.
          </Fact>
          <Fact label="Undo">
            Yes. Archived notes, the merged originals included, can be restored from Notes; a merged
            note can then be archived.
          </Fact>
          <Fact label="Who approves">Only you. The session waits for your answer.</Fact>
          <Fact label="If you don’t answer">
            Nothing changes. The proposal stays here and {agent} stays over budget.
          </Fact>
        </dl>
        <BeforeAfter cleanup={cleanup} names={names} />
        <section aria-label="Changes" className="grid gap-2.5">
          <h2 className="m-0 font-mono text-small tracking-[0.06em] text-dim uppercase">
            Changes <span className="text-fg">{cleanup.changes.length}</span> · applied together
          </h2>
          {cleanup.changes.map((change) => (
            <ChangeBlock
              key={`${change.kind}-${touchedIds(change).join('-')}`}
              change={change}
              cleanup={cleanup}
              names={names}
              agents={agents ?? []}
            />
          ))}
        </section>
        {refused ? (
          <Link
            to={sessionPath(cleanup.sessionId)}
            className={cx(buttonClasses('secondary'), 'justify-self-start')}
          >
            <Icon name="chat" size={14} />
            Open the cleanup session
          </Link>
        ) : null}
      </div>
      {open ? (
        <Footer
          cleanup={cleanup}
          stale={stale}
          busy={decide.isPending}
          onApprove={() => send('approve')}
          onReject={() => send('reject')}
        />
      ) : null}
    </>
  );
};
