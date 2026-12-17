import { Banner } from '@/components/ui/Banner';
import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { TextArea } from '@/components/ui/TextArea';
import { describeFailure } from '@/lib/failure';

import { lessonConflict, useMoveLesson } from '../api/queries';
import { archivedReason, lessonReviewer, lessonWriter, targetWord } from '../logic/words';
import type { Agent } from '../../library/api/types';
import { shortDate } from '../../plan/logic/labels';
import { Tag } from '../../plan/components/Atoms';
import { useSessionsByIds } from '../../sessions/api/boundedReads';
import type { OwnerMove } from '../logic/review';
import { lessonStateOf, ownerMovesOf } from '../logic/review';
import { dayTime, LessonPill } from './Atoms';
import {
  CardAbout,
  CardFooter,
  CardHead,
  cardActionButton as actionButton,
  CardShell,
  ReasonNote,
} from './CardParts';
import { SendPanel } from './SendPanel';

/*
 * One lesson, drawn as a hub suggestion's card is (SuggestionCard.tsx; the shared parts are in
 * CardParts.tsx): its title and status pill, the plan it came from (named only where the card is not
 * already in that plan's review), its cause, when it applies, the change and how to tell it was
 * made, who wrote and reviewed it, and the owner's moves from its status, exactly those the lesson
 * route allows. Archive asks for the reason first, as the Inbox's Dismiss does. Approve opens the
 * Send to panel in place (SendPanel.tsx), which approves and sends or approves only; an approved
 * lesson not sent yet offers Send to an agent, and a sent one says where it went. The lesson's own
 * buttons step aside while a panel is open.
 */

const moveLabels: Record<Exclude<OwnerMove, 'archived'>, string> = {
  approved: 'Approve…',
  applied: 'Mark applied',
};

const reviewedVerb: Partial<Record<LessonView['status'], string>> = {
  approved: 'approved by',
  applied: 'marked applied by',
  archived: 'archived by',
};

const FieldRow = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <>
    <dt className="pt-px text-small leading-normal text-faint">{label}</dt>
    <dd className="m-0 min-w-0 leading-normal whitespace-pre-wrap text-prose max-[720px]:mb-2">
      {children}
    </dd>
  </>
);

/**
 * Where a sent lesson went, read through its session from the session list the page already holds:
 * "Sent to planner-hub in Weekly planning, 6 Nov, 10:14". The session's own push can come after the
 * lesson's, so one not listed yet is named as a session; a deleted session has left no id.
 */
const SentLine = ({
  lesson,
  agents,
}: {
  readonly lesson: LessonView;
  readonly agents: ReadonlyArray<Agent> | undefined;
}): ReactElement | null => {
  const id = lesson.dispatchedSessionId;
  const sessions = useSessionsByIds(id === null ? [] : [id]).data;
  if (lesson.dispatchedAt === null) {
    return null;
  }
  const session = id === null ? undefined : sessions?.find((one) => one.id === id);
  const agent =
    session === undefined
      ? null
      : (agents?.find((one) => one.id === session.agentId)?.name ?? 'a deleted agent');
  const where = ((): ReactNode => {
    if (id === null) {
      return <>Sent to an agent; the session was deleted</>;
    }
    const link = (
      <Link to={`/sessions?id=${id}`} className="text-acc no-underline hover:text-acc-2">
        {session === undefined ? 'a session' : (session.title ?? 'Untitled session')}
      </Link>
    );
    return agent === null ? (
      <>Sent to {link}</>
    ) : (
      <>
        Sent to <b>{agent}</b> in {link}
      </>
    );
  })();
  return (
    <p className="m-0 grid grid-cols-[13px_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[12.5px] leading-normal text-dim [&_b]:font-medium [&_b]:text-fg">
      <Icon name="send" size={13} className="mt-[3px] text-st-queued" />
      <span>
        {where}
        <span className="text-faint">, {dayTime(lesson.dispatchedAt)}</span>
      </span>
    </p>
  );
};

/** The owner's buttons on a lesson: exactly the moves its status allows, and Send to an agent. */
const Actions = ({
  lesson,
  busy,
  onArchive,
  onSend,
  onMove,
}: {
  readonly lesson: LessonView;
  readonly busy: boolean;
  readonly onArchive: () => void;
  /** Opens the Send to panel. */
  readonly onSend: () => void;
  readonly onMove: (to: OwnerMove) => void;
}): ReactElement => {
  const moves = ownerMovesOf(lesson.status);
  const forward = moves.filter((to): to is Exclude<OwnerMove, 'archived'> => to !== 'archived');
  // a lesson goes to an agent once: approving one sent before (then archived) only approves it
  const unsent = lesson.dispatchedAt === null;
  const sendable = lesson.status === 'approved' && unsent;
  // an approved lesson not sent yet can still go to an agent, and that leads; once sent, or from
  // pending, the move that finishes the review leads; from archived, approving again is a step back
  const solid = lesson.status === 'archived' || sendable ? null : (forward[0] ?? null);
  return (
    <>
      {moves.includes('archived') ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          className={actionButton}
          onClick={onArchive}
        >
          Archive…
        </Button>
      ) : null}
      {forward.map((to) => {
        const opens = to === 'approved' && unsent;
        return (
          <Button
            key={to}
            size="sm"
            variant={to === solid ? 'primary' : 'secondary'}
            disabled={busy}
            className={actionButton}
            onClick={() => (opens ? onSend() : onMove(to))}
          >
            {to === 'approved' && !opens ? 'Approve' : moveLabels[to]}
          </Button>
        );
      })}
      {sendable ? (
        <Button size="sm" disabled={busy} className={actionButton} onClick={onSend}>
          <Icon name="send" size={13} />
          Send to an agent
        </Button>
      ) : null}
    </>
  );
};

/** "Written by planner · from card #433 · approved by you", or the date until it is reviewed. */
const Byline = ({
  lesson,
  agents,
}: {
  readonly lesson: LessonView;
  readonly agents: ReadonlyArray<Agent> | undefined;
}): ReactElement => {
  const verb = reviewedVerb[lesson.status];
  const reviewed =
    lesson.reviewedByKind === null || verb === undefined ? null : (
      <>
        {verb} <b>{lessonReviewer(lesson, agents)}</b>
      </>
    );
  return (
    <>
      Written by <b>{lessonWriter(lesson, agents)}</b>
      {lesson.instanceTaskId === null ? null : (
        <>
          {' · '}from card <b className="font-mono">#{lesson.instanceTaskId}</b>
        </>
      )}
      {' · '}
      {reviewed ?? shortDate(lesson.createdAt)}
    </>
  );
};

interface LessonCardProps {
  readonly lesson: LessonView;
  readonly agents: ReadonlyArray<Agent> | undefined;
  /** The title of a plan by id, for the plans a lesson was applied in. */
  readonly planTitle: (id: number) => string;
  /** Opens the lesson's plan review; left out where the card already sits in that review. */
  readonly onOpenPlan?: (planId: number) => void;
}

export const LessonCard = ({
  lesson,
  agents,
  planTitle,
  onOpenPlan,
}: LessonCardProps): ReactElement => {
  const move = useMoveLesson();
  const [archiving, setArchiving] = useState(false);
  const [sending, setSending] = useState(false);
  const [reason, setReason] = useState('');
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const moves = ownerMovesOf(lesson.status);
  const trimmed = reason.trim();

  const send = (to: OwnerMove): void => {
    setProblem(null);
    move.mutate(
      { lesson, to, ...(to === 'archived' ? { reason: trimmed } : {}) },
      {
        onSuccess: () => {
          setStale(false);
          setArchiving(false);
          setSending(false);
          setReason('');
        },
        onError: (error) => {
          // a 409 laid the current lesson over the list; what it allows now is drawn from it
          if (lessonConflict(error) !== null) {
            setStale(true);
            setSending(false);
            return;
          }
          setProblem(describeFailure(error).message);
        },
      },
    );
  };

  const plan = `#${lesson.fromPlanId} ${planTitle(lesson.fromPlanId)}`;

  return (
    <CardShell label={lesson.class} panelOpen={archiving || sending}>
      <CardHead
        title={lesson.class}
        pill={<LessonPill state={lessonStateOf(lesson)} />}
        itemId={<ItemId id={lesson.id} kind="lesson" />}
      />
      {onOpenPlan === undefined ? null : (
        <CardAbout>
          From plan
          <button
            type="button"
            onClick={() => onOpenPlan(lesson.fromPlanId)}
            className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-small text-acc hover:text-acc-2"
          >
            {plan}
          </button>
        </CardAbout>
      )}
      {stale ? (
        <Banner tone="warn" role="note">
          <b>This lesson changed since you loaded it.</b> Showing the current version.
        </Banner>
      ) : null}
      {problem === null ? null : (
        <Banner tone="warn" role="alert">
          {problem}
        </Banner>
      )}
      <dl className="m-0 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3.5 gap-y-[7px] text-ui max-[720px]:grid-cols-1 max-[720px]:gap-y-0.5">
        <FieldRow label="Cause">{lesson.cause}</FieldRow>
        <FieldRow label="Applies when">{lesson.appliesWhen}</FieldRow>
        <FieldRow label="Change">
          <Tag className="mr-1.5 align-[1px]">{targetWord(lesson.changeTargetKind)}</Tag>
          {lesson.changeTarget}
        </FieldRow>
        <FieldRow label="Done when">{lesson.endState}</FieldRow>
        {lesson.cost === null ? null : <FieldRow label="Cost">{lesson.cost}</FieldRow>}
        {lesson.appliedPlanIds.length === 0 ? null : (
          <FieldRow label="Applied in">
            {lesson.appliedPlanIds.map((id) => `#${id} ${planTitle(id)}`).join(', ')}
          </FieldRow>
        )}
      </dl>
      {lesson.statusReason === null ? null : (
        <ReasonNote>
          {lesson.status === 'archived' ? archivedReason(lesson.statusReason) : lesson.statusReason}
        </ReasonNote>
      )}
      <SentLine lesson={lesson} agents={agents} />
      {archiving ? (
        <Field label="Why? The reason is kept with the lesson">
          {(id) => (
            <TextArea
              id={id}
              autoFocus
              prose
              minHeight={64}
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why this lesson won't be acted on"
            />
          )}
        </Field>
      ) : null}
      {sending ? (
        <SendPanel
          lesson={lesson}
          plan={plan}
          onClose={() => setSending(false)}
          moving={move.isPending}
          onApproveOnly={lesson.status === 'approved' ? null : () => send('approved')}
        />
      ) : null}
      <CardFooter
        panelOpen={archiving || sending}
        byline={<Byline lesson={lesson} agents={agents} />}
      >
        {archiving ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={move.isPending}
              className={actionButton}
              onClick={() => {
                setArchiving(false);
                setReason('');
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={move.isPending || trimmed === ''}
              className={actionButton}
              onClick={() => send('archived')}
            >
              Archive lesson
            </Button>
          </>
        ) : null}
        {moves.length === 0 || archiving || sending ? null : (
          <Actions
            lesson={lesson}
            busy={move.isPending}
            onArchive={() => setArchiving(true)}
            onSend={() => setSending(true)}
            onMove={send}
          />
        )}
      </CardFooter>
    </CardShell>
  );
};
