import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement, Ref } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import type { BadgeTone } from '@/components/ui/Badge';
import type { DiffLayout } from '@/components/ui/DiffRows';
import { EmptyState } from '@/components/ui/EmptyState';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';
import { Spinner } from '@/components/ui/Spinner';

import {
  approveEffect,
  accessSwap,
  approveLabel,
  isAccessRequest,
} from '../../hostAccess/logic/accessRequest';
import { useSession } from '../../sessions/api/queries';
import { AccessRequestBody } from './AccessRequestBody';
import type { UntilDraft } from '../../hostAccess/components/useUntilDraft';
import { useUntilDraft } from '../../hostAccess/components/useUntilDraft';
import { useChange, useDecideChange } from '../api/queries';
import { textChange } from '../logic/changedFields';
import { isScoped } from '../logic/scope';
import { authorNames, cardMode, kindWord, operationWord, staleHint } from '../logic/present';
import { Authors } from './Authors';
import { ScopeStrip } from './ScopeStrip';
import type { Fresh } from './DetailBanners';
import { DetailBanners, freshAfter } from './DetailBanners';
import { ChangeFields } from './ChangeFields';
import { DecisionBlock } from './DecisionBlock';
import { DeleteImpact } from './DeleteImpact';
import { Ago, DetailHeader, linkClass } from './DetailParts';
import { OrgChange } from './OrgChange';
import { DetailFooter, DismissFooter } from './DetailFooter';
import { GitRequest } from './GitRequest';
import { TextDiff } from './TextDiff';

/** The operation's tag: a create in green, an update in cyan, a delete in the danger red. */
const operationTone: Record<LibraryChangeDetail['operation'], BadgeTone> = {
  create: 'ok',
  update: 'accent',
  delete: 'crit',
};

/** The solid button: Delete for a delete, the exact grant for an SSH access request, else Approve. */
const approveWordOf = (detail: LibraryChangeDetail, draft: UntilDraft): string => {
  if (isAccessRequest(detail)) {
    return approveLabel(draft.edited ?? detail.proposed.until, detail.proposed.level);
  }
  return detail.operation === 'delete' ? 'Delete' : 'Approve';
};

/** The line beside the buttons: why Approve is off, or what approving does. */
const hintOf = (detail: LibraryChangeDetail, draft: UntilDraft): string => {
  if (detail.stale) {
    return staleHint(detail);
  }
  if (isAccessRequest(detail) && detail.current !== null) {
    const until = draft.edited ?? detail.proposed.until;
    return approveEffect(
      accessSwap(detail.current, until, Date.now()),
      until,
      detail.proposed.level,
    );
  }
  return idleHint(detail);
};

const idleHint = (detail: LibraryChangeDetail): string =>
  detail.operation === 'delete'
    ? 'Nothing is deleted until you approve. It cannot be undone.'
    : 'Nothing applies until you approve.';

/**
 * What the request is about, after the title: the item's id as the header form ("agent #4"), "gets
 * an id when approved" for a create; nothing for a kind whose target is no numbered Library item (a
 * git request shows its pull request in its own section).
 */
const TargetRef = ({ detail }: { readonly detail: LibraryChangeDetail }): ReactElement | null => {
  if (
    detail.kind === 'git' ||
    detail.kind === 'sshAccess' ||
    detail.kind === 'toolchain' ||
    detail.kind === 'org'
  ) {
    return null;
  }
  if (detail.targetId === null) {
    return (
      <span className="text-ui text-dim">
        new {kindWord(detail.kind)} · gets an id when approved
      </span>
    );
  }
  return <ItemId kind={kindWord(detail.kind)} id={detail.targetId} />;
};

/** The kind word of the request's own id: agents say "change 1947", and "git request" for a git one. */
const ownIdKind = (detail: LibraryChangeDetail): string =>
  detail.kind === 'git' ? 'git request' : 'change';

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
  const mode = cardMode(detail);
  return (
    <DetailHeader
      titleRef={titleRef}
      onBack={onBack}
      title={detail.targetName}
      ownId={<ItemId kind={ownIdKind(detail)} id={detail.id} />}
      titleId={<TargetRef detail={detail} />}
      tags={
        <>
          <KindTag kind="change" />
          {detail.kind === 'sshAccess' ? null : (
            <Badge tone={operationTone[detail.operation]}>{operationWord(detail.operation)}</Badge>
          )}
          <Badge>{kindWord(detail.kind)}</Badge>
          {detail.kind === 'sshAccess' ? <Badge>your servers</Badge> : null}
          {detail.kind === 'sshAccess' ? <Badge>{detail.proposed.level}</Badge> : null}
          {detail.status === 'withdrawn' ? <Badge>Withdrawn</Badge> : null}
          {waiting && detail.stale ? <Badge tone="warn">Stale</Badge> : null}
          {waiting && mode === 'updating' ? <Badge tone="warn">Being updated</Badge> : null}
          {waiting && mode === 'dismiss' ? <Badge tone="warn">Nobody can update it</Badge> : null}
          {detail.status === 'approved' ? <Badge tone="ok">Approved</Badge> : null}
          {detail.status === 'rejected' ? <Badge tone="crit">Rejected</Badge> : null}
          {detail.status === 'replaced' ? <Badge>Replaced</Badge> : null}
        </>
      }
      meta={
        <>
          <b className="font-semibold text-fg">{authorNames(detail)}</b>{' '}
          {detail.kind === 'sshAccess' ? 'asked' : 'proposed'} <Ago iso={detail.createdAt} />
          {detail.proposerSessionId === null || detail.authors.length > 1 ? null : (
            <>
              {' · '}
              <Link to={`/sessions?id=${detail.proposerSessionId}`} className={linkClass}>
                from session{session.data?.title ? ` ${session.data.title}` : ''}
              </Link>
            </>
          )}
          {detail.kind === 'sshAccess' ? ' · Only you can approve it.' : null}
        </>
      }
    />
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
 * What the request changes, by its kind: a delete what it takes away, an org chart change its edits
 * and what they do (OrgChange.tsx), any other its changed fields.
 */
const WhatChanges = ({
  detail,
  draft,
}: {
  readonly detail: LibraryChangeDetail;
  readonly draft: UntilDraft;
}): ReactElement | null => {
  if (detail.operation === 'delete') {
    return <DeleteImpact detail={detail} />;
  }
  if (isAccessRequest(detail)) {
    return <AccessRequestBody detail={detail} draft={draft} />;
  }
  return detail.kind === 'org' ? <OrgChange detail={detail} /> : <ChangeFields detail={detail} />;
};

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
  const draft = useUntilDraft(query.data?.status);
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

  const who = authorNames(detail);
  const waiting = detail.status === 'pending';
  const mode = cardMode(detail);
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
      {
        id,
        how,
        ...(how === 'reject' && trimmed !== '' ? { note: trimmed } : {}),
        ...(how === 'approve' && draft.edited !== undefined ? { until: draft.edited } : {}),
        // pins the approval to the card on screen: one written to since is refused, not applied
        ...(how === 'approve' ? { revision: detail.authors.length } : {}),
      },
      {
        onSuccess: (decided) => settle(freshAfter(how, decided, mode === 'dismiss')),
        onError: (error) => setProblem(error.message),
      },
    );
  };

  return (
    <>
      <Header detail={detail} titleRef={titleRef} onBack={onBack} />
      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 content-start gap-[22px] overflow-auto px-5 pt-[18px] pb-7 max-[760px]:gap-5 max-[760px]:px-4 max-[760px]:pt-4 max-[760px]:pb-6"
      >
        <DetailBanners detail={detail} fresh={fresh} problem={problem} />
        {waiting ? null : <DecisionBlock detail={detail} onOpen={onOpen} />}
        {isScoped(detail) ? <ScopeStrip detail={detail} /> : null}
        <Authors detail={detail} />
        <WhatChanges detail={detail} draft={draft} />
        {detail.kind === 'git' ? <GitRequest detail={detail} /> : null}
        {detail.kind === 'git' ||
        detail.kind === 'sshAccess' ||
        detail.operation === 'delete' ||
        text.before === text.after ? null : (
          <TextDiff
            label={text.label}
            before={text.before}
            after={text.after}
            layout={layout}
            onLayoutChange={onLayoutChange}
          />
        )}
      </div>
      {waiting && mode === 'dismiss' ? (
        <DismissFooter
          hint="Nobody can update this request. Dismiss it to close it."
          busy={decide.isPending}
          onDismiss={() => run('reject')}
        />
      ) : null}
      {waiting && mode === 'decide' ? (
        <DetailFooter
          proposer={who}
          approveOff={detail.stale}
          approveWord={approveWordOf(detail, draft)}
          destructive={detail.operation === 'delete'}
          hint={hintOf(detail, draft)}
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
