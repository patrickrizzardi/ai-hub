import { Banner } from '@/components/ui/Banner';
import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { CopyButton } from '@/components/ui/CopyButton';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';
import { isWebLink } from '@/lib/cards';
import { describeFailure } from '@/lib/failure';

import { useProjects } from '../../library/api/queries';
import { useSession } from '../../sessions/api/queries';
import { useAnswerCard, usePlanTitle } from '../api/queries';
import type { Answered } from '../logic/waiting';
import { isConflictTitled } from '../logic/ruleConflict';
import { askerName, cardRef, statusWord } from '../logic/waiting';
import { ApprovalDecision } from './DecisionBlock';
import { Ago, DetailHeader, linkClass, QuotedMarkdown, Section } from './DetailParts';
import { DetailFooter } from './DetailFooter';
import type { ConflictDiffState } from './RuleConflictDiff';
import { RuleConflictDiff } from './RuleConflictDiff';

/** What the owner just did to the card open on screen, confirmed above its body. */
type Fresh = 'approved' | 'rejected' | null;

/** A link on the card: https opens in a new tab; a repo path has no viewer here, so it is text to copy. */
const CardLink = ({ link }: { readonly link: string }): ReactElement =>
  isWebLink(link) ? (
    <a
      href={link}
      target="_blank"
      rel="noopener noreferrer"
      className={`${linkClass} font-mono text-small leading-[1.4] font-medium [overflow-wrap:anywhere]`}
    >
      {link}
    </a>
  ) : (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-mono text-small leading-[1.4] font-medium [overflow-wrap:anywhere] text-acc">
        {link}
      </span>
      <CopyButton text={link} label={`Copy ${link}`} />
    </span>
  );

/** The card in one line: its id and title, where it stands, and the plan it belongs to. */
const CardSummary = ({
  task,
  answered,
}: {
  readonly task: TaskView;
  readonly answered: Answered | null;
}): ReactElement => {
  const planTitle = usePlanTitle(task.planId);
  const status =
    answered === null ? 'Blocked, waiting on you' : statusWord(answered.current.status);
  return (
    <Section title="The card" label="Card">
      <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-[12.5px] text-dim [&_b]:font-medium [&_b]:text-fg">
        <span>
          <b>{cardRef(task)}</b> {task.title}
        </span>
        <span>
          Status <b>{status}</b>
        </span>
        <span>
          Plan <b>{task.planId === null ? 'None' : (planTitle ?? `Plan ${task.planId}`)}</b>
        </span>
      </div>
    </Section>
  );
};

export interface ApprovalDetailProps {
  /** The card as it asks: as the hub holds it while it waits, as it was when it left once answered. */
  readonly task: TaskView;
  /** Set once the card left the waiting list: how, and when. */
  readonly answered: Answered | null;
  /** Put the keyboard focus on the title when it opens, as a phone does after the list. */
  readonly focusTitle: boolean;
  readonly onBack: () => void;
  /** The owner answered this card, so the list's Decided group should be showing it. */
  readonly onDecided: () => void;
}

/**
 * A card waiting on the owner: the agent's question, the card's links, a summary of the card, and
 * the actions. The parent keys it by card, so a note being written and a confirmation belong to one
 * card. Approve moves the card back to In progress with the owner's approval; Reject asks why first.
 */
export const ApprovalDetail = ({
  task,
  answered,
  focusTitle,
  onBack,
  onDecided,
  conflictDiff,
}: ApprovalDetailProps & {
  /** What the Inbox knows of the rule-sync conflicts; with it a conflict card shows the two versions' diff. */
  readonly conflictDiff?: ConflictDiffState;
}): ReactElement => {
  const answer = useAnswerCard();
  const projects = useProjects().data;
  const session = useSession(task.acceptedSessionId);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState<Fresh>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);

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
    if (focusTitle) {
      titleRef.current?.focus();
    }
  }, [focusTitle]);

  const who = askerName(task);
  const ref = cardRef(task);
  const waiting = answered === null;
  const project =
    task.projectId === null
      ? 'No project'
      : (projects?.find((one) => one.id === task.projectId)?.name ?? `Project ${task.projectId}`);
  const trimmed = note.trim();

  const run = (how: 'approve' | 'reject'): void => {
    if (how === 'reject' && trimmed === '') {
      setProblem(`Write why first: ${who} reads your note.`);
      return;
    }
    setProblem(null);
    answer.mutate(
      { task, how, ...(how === 'reject' ? { note: trimmed } : {}) },
      {
        onSuccess: ({ recorded }) => {
          if (!recorded) {
            // the card was asked again while this answer was out: it answered the earlier question
            setProblem(
              `${ref} was asked again before your answer came back. The new question is shown, and your answer went to the earlier one.`,
            );
            setRejecting(false);
            setNote('');
            return;
          }
          setFresh(how === 'approve' ? 'approved' : 'rejected');
          setRejecting(false);
          setNote('');
          onDecided();
          titleRef.current?.focus();
        },
        // a 409 swapped the fresh card in: still waiting, the note stays for another try
        onError: (error) => setProblem(describeFailure(error).message),
      },
    );
  };

  return (
    <>
      <DetailHeader
        titleRef={titleRef}
        onBack={onBack}
        title={task.title}
        ownId={<ItemId kind="card" id={task.id} />}
        tags={
          <>
            <KindTag kind="approval" />
            <Badge>{project}</Badge>
            {answered?.outcome === 'approved' ? <Badge tone="ok">Approved</Badge> : null}
            {answered?.outcome === 'rejected' ? <Badge tone="crit">Rejected</Badge> : null}
          </>
        }
        meta={
          <>
            <b className="font-semibold text-fg">{who}</b> asked <Ago iso={task.statusChangedAt} />
            {' · '}
            <Link to={`/board?card=${task.id}`} className={linkClass}>
              Open the card on the board
            </Link>
            {task.acceptedSessionId === null ? null : (
              <>
                {' · '}
                <Link to={`/sessions?id=${task.acceptedSessionId}`} className={linkClass}>
                  from session{session.data?.title ? ` ${session.data.title}` : ''}
                </Link>
              </>
            )}
          </>
        }
      />
      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 content-start gap-[22px] overflow-auto px-5 pt-[18px] pb-7 max-[760px]:gap-5 max-[760px]:px-4 max-[760px]:pt-4 max-[760px]:pb-6"
      >
        {fresh === 'approved' ? (
          <Banner tone="ok">
            <b>Approved.</b> {who} picks {ref} back up with your approval.
          </Banner>
        ) : null}
        {fresh === 'rejected' ? (
          <Banner tone="neutral">
            <b>Rejection sent.</b> {who} picks {ref} back up and reads your note.
          </Banner>
        ) : null}
        {problem === null ? null : (
          <Banner tone="warn" role="alert">
            {problem}
          </Banner>
        )}
        {answered === null ? null : <ApprovalDecision answered={answered} />}
        <Section title={`Request from ${who}`} label="Request">
          <QuotedMarkdown source={task.blockedReason ?? 'No question was left on the card.'} />
        </Section>
        {conflictDiff === undefined ? null : (
          <RuleConflictDiff state={conflictDiff} conflictTitled={isConflictTitled(task)} />
        )}
        {task.links.length === 0 ? null : (
          <Section title="Links on the card" label="Links">
            <div className="grid gap-1">
              {task.links.map((link) => (
                <CardLink key={link} link={link} />
              ))}
            </div>
          </Section>
        )}
        <CardSummary task={task} answered={answered} />
      </div>
      {waiting ? (
        <DetailFooter
          proposer={who}
          approveOff={false}
          hint={`Approve sends your approval and returns ${ref} to In progress.`}
          busy={answer.isPending}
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
