import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement, Ref } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import type { BadgeTone } from '@/components/ui/Badge';
import type { DiffLayout } from '@/components/ui/DiffRows';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { KindTag } from '@/components/ui/KindTag';
import { Spinner } from '@/components/ui/Spinner';

import { useSession } from '../../sessions/api/queries';
import { useChange, useDecideChange } from '../api/queries';
import { textChange } from '../logic/changedFields';
import {
  appliedMessage,
  kindWord,
  operationWord,
  proposerName,
  staleMessage,
} from '../logic/present';
import { ChangeFields } from './ChangeFields';
import { DecisionBlock } from './DecisionBlock';
import { DeleteImpact } from './DeleteImpact';
import { OrgChange } from './OrgChange';
import { Ago, Banner, linkClass, Quote, Section } from './DetailParts';
import { DetailFooter } from './DetailFooter';
import { TextDiff } from './TextDiff';

/** The operation's tag: a create in green, an update in cyan, a delete in the danger red. */
const operationTone: Record<LibraryChangeDetail['operation'], BadgeTone> = {
  create: 'ok',
  update: 'accent',
  delete: 'crit',
};

/** What the owner just did to the request open on screen, confirmed above its body. */
type Fresh = 'applied' | 'sent' | null;

const Header = ({
  detail,
  titleRef,
  onBack,
}: {
  readonly detail: LibraryChangeDetail;
  readonly titleRef: Ref<HTMLHeadingElement>;
  readonly onBack: () => void;
}): ReactElement => {
  // the session the request came from, named by its title once that is read
  const session = useSession(detail.proposerSessionId);
  const waiting = detail.status === 'pending';
  return (
    <header className="grid flex-none gap-2.5 border-b border-line-solid px-5 pt-4 pb-3.5 max-[760px]:px-4 max-[760px]:pt-3">
      <button
        type="button"
        onClick={onBack}
        className="-mt-1 -ml-2 hidden items-center gap-1 justify-self-start rounded-control border-0 bg-transparent py-2 pr-2.5 pl-1.5 text-ui leading-none font-medium text-dim hover:bg-surface-2 hover:text-fg max-[760px]:inline-flex"
      >
        <Icon name="chevron" size={16} className="rotate-180" />
        Inbox
      </button>
      <div className="flex flex-wrap items-center gap-1.5">
        <KindTag kind="change" />
        <Badge tone={operationTone[detail.operation]}>{operationWord(detail.operation)}</Badge>
        <Badge>{kindWord(detail.kind)}</Badge>
        {waiting && detail.stale ? <Badge tone="warn">Stale</Badge> : null}
        {detail.status === 'approved' ? <Badge tone="ok">Approved</Badge> : null}
        {detail.status === 'rejected' ? <Badge tone="crit">Rejected</Badge> : null}
        {detail.status === 'replaced' ? <Badge>Replaced</Badge> : null}
      </div>
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="m-0 text-title font-semibold tracking-[-0.015em] [overflow-wrap:anywhere] focus-visible:outline-offset-4"
      >
        {detail.targetName}
      </h1>
      <div className="text-ui leading-normal text-dim">
        <b className="font-semibold text-fg">{proposerName(detail)}</b> proposed{' '}
        <Ago iso={detail.createdAt} />
        {detail.proposerSessionId === null ? null : (
          <>
            {' · '}
            <Link to={`/sessions?id=${detail.proposerSessionId}`} className={linkClass}>
              from session{session.data?.title ? ` ${session.data.title}` : ''}
            </Link>
          </>
        )}
      </div>
    </header>
  );
};

interface ChangeDetailProps {
  readonly id: number;
  readonly layout: DiffLayout;
  readonly onLayoutChange: (layout: DiffLayout) => void;
  /** Put the keyboard focus on the title when it opens, as a phone does after the list. */
  readonly focusTitle: boolean;
  readonly onBack: () => void;
  /** Opens another request, such as the one that replaced this. */
  readonly onOpen: (id: number) => void;
  /** The owner decided this request, so the list's Decided group should be showing it. */
  readonly onDecided: () => void;
}

/**
 * The selected request: its header, the agent's reason, what it changes, and the actions. The
 * parent keys it by request, so a note being written and a confirmation belong to one request.
 */
export const ChangeDetail = ({
  id,
  layout,
  onLayoutChange,
  focusTitle,
  onBack,
  onOpen,
  onDecided,
}: ChangeDetailProps): ReactElement => {
  const query = useChange(id);
  const decide = useDecideChange();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState<Fresh>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  const detail = query.data;
  const opened = detail !== undefined;

  // the note field takes room from the body, so the body scrolls to its end to keep the diff's
  // last lines in view; Cancel brings the Reject button back, and the keyboard goes back to it
  useEffect(() => {
    if (rejecting && bodyRef.current !== null) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
    if (!rejecting && cancelled.current) {
      cancelled.current = false;
      rejectRef.current?.focus();
    }
  }, [rejecting]);

  useEffect(() => {
    if (focusTitle && opened) {
      titleRef.current?.focus();
    }
  }, [focusTitle, opened]);

  if (detail === undefined) {
    return query.isError ? (
      <EmptyState
        className="m-auto"
        title="This request is not here"
        description={query.error.message}
      />
    ) : (
      <Spinner className="m-auto" label="Loading the request" />
    );
  }

  const who = proposerName(detail);
  const waiting = detail.status === 'pending';
  const text = textChange(detail);
  const trimmed = note.trim();
  const settle = (next: Fresh): void => {
    setFresh(next);
    setRejecting(false);
    setNote('');
    onDecided();
    titleRef.current?.focus();
  };
  const run = (how: 'approve' | 'reject'): void => {
    setProblem(null);
    decide.mutate(
      { id, how, ...(how === 'reject' && trimmed !== '' ? { note: trimmed } : {}) },
      {
        onSuccess: () => settle(how === 'approve' ? 'applied' : 'sent'),
        onError: (error) => setProblem(error.message),
      },
    );
  };
  const stale = waiting && detail.stale ? staleMessage(detail) : null;

  return (
    <>
      <Header detail={detail} titleRef={titleRef} onBack={onBack} />
      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 content-start gap-[22px] overflow-auto px-5 pt-[18px] pb-7 max-[760px]:gap-5 max-[760px]:px-4 max-[760px]:pt-4 max-[760px]:pb-6"
      >
        {fresh === 'applied' ? (
          <Banner tone="ok">
            <b>Applied.</b> {appliedMessage(detail)}
          </Banner>
        ) : null}
        {fresh === 'sent' ? (
          <Banner tone="neutral">
            <b>Rejection sent.</b> {who}{' '}
            {detail.decisionNote === null
              ? 'can propose again.'
              : 'reads your note and can propose again.'}
          </Banner>
        ) : null}
        {problem === null ? null : (
          <Banner tone="warn" role="alert">
            {problem}
          </Banner>
        )}
        {stale === null ? null : (
          <Banner tone="warn" role="note">
            <b>{stale.lead}</b> {stale.rest}
          </Banner>
        )}
        {waiting && detail.applyError !== null ? (
          <Banner tone="warn" role="note">
            <b>The last approval could not be applied.</b> {detail.applyError}
          </Banner>
        ) : null}
        {waiting ? null : <DecisionBlock detail={detail} onOpen={onOpen} />}
        <Section title={`Reason from ${who}`} label="Reason">
          <Quote>{detail.reason}</Quote>
        </Section>
        {detail.operation === 'delete' ? <DeleteImpact detail={detail} /> : null}
        {detail.kind === 'org' ? <OrgChange detail={detail} /> : null}
        {detail.operation === 'delete' || detail.kind === 'org' ? null : (
          <ChangeFields detail={detail} />
        )}
        {detail.operation === 'delete' || text.before === text.after ? null : (
          <TextDiff
            label={text.label}
            before={text.before}
            after={text.after}
            layout={layout}
            onLayoutChange={onLayoutChange}
          />
        )}
      </div>
      {waiting ? (
        <DetailFooter
          detail={detail}
          busy={decide.isPending}
          rejecting={rejecting}
          note={note}
          onNoteChange={setNote}
          onApprove={() => run('approve')}
          onStartReject={() => setRejecting(true)}
          onCancelReject={() => {
            cancelled.current = true;
            setRejecting(false);
            setNote('');
          }}
          onSendReject={() => run('reject')}
          rejectRef={rejectRef}
        />
      ) : null}
    </>
  );
};
