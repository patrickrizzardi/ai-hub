import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';
import { describeFailure } from '@/lib/failure';

import { lessonConflict } from '../../inbox/api/queries';
import { Banner } from '../../inbox/components/DetailParts';
import { lessonReviewer, lessonWriter, targetWord } from '../../inbox/logic/lessons';
import type { Agent } from '../../library/api/types';
import { shortDate } from '../../plan/logic/labels';
import { Tag } from '../../plan/components/Atoms';
import { useMoveLesson } from '../api/queries';
import type { OwnerMove } from '../logic/review';
import { ownerMovesOf } from '../logic/review';
import { LessonPill } from './Atoms';

/*
 * One lesson of a plan's review (docs/mockups/lessons-page.html `.lesson`): what it is, its cause,
 * when it applies, the change and how to tell it was made, who wrote and reviewed it, and the
 * owner's moves from its status, exactly those the lesson route allows. Archive asks for the reason
 * first, as the Inbox's Dismiss does.
 */

const actionButton = 'max-[720px]:min-h-10 max-[720px]:flex-1';

const moveLabels: Record<Exclude<OwnerMove, 'archived'>, string> = {
  approved: 'Approve',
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

interface LessonCardProps {
  readonly lesson: LessonView;
  readonly agents: ReadonlyArray<Agent> | undefined;
  /** The title of a plan by id, for the plans a lesson was applied in. */
  readonly planTitle: (id: number) => string;
}

export const LessonCard = ({ lesson, agents, planTitle }: LessonCardProps): ReactElement => {
  const move = useMoveLesson();
  const [archiving, setArchiving] = useState(false);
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
          setReason('');
        },
        onError: (error) => {
          // a 409 laid the current lesson over the list; what it allows now is drawn from it
          if (lessonConflict(error) !== null) {
            setStale(true);
            return;
          }
          setProblem(describeFailure(error).message);
        },
      },
    );
  };

  const verb = reviewedVerb[lesson.status];
  const reviewed =
    lesson.reviewedByKind === null || verb === undefined ? null : (
      <>
        {verb} <b>{lessonReviewer(lesson, agents)}</b>
      </>
    );
  const forward = moves.filter((to): to is Exclude<OwnerMove, 'archived'> => to !== 'archived');
  // the move that finishes the lesson's review leads; from archived, approving again is a step back
  const solid = lesson.status === 'archived' ? null : (forward[0] ?? null);

  return (
    <article
      aria-label={lesson.class}
      className="grid gap-2.5 rounded-control bg-surface px-4 py-3.5 ring-1 ring-line ring-inset"
    >
      <div className="flex items-start gap-2.5">
        <h3 className="m-0 min-w-0 flex-1 text-body leading-[1.35] font-medium text-fg">
          {lesson.class}
        </h3>
        <LessonPill status={lesson.status} />
      </div>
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
      {lesson.statusReason === null ? null : (
        <p className="m-0 rounded-chip bg-surface-2 px-2.5 py-[7px] text-label leading-normal text-dim">
          {lesson.statusReason}
        </p>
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
      {archiving ? (
        <div className="grid gap-2.5">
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
          <div className="flex items-center justify-end gap-1.5">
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
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-small text-faint [&_b]:font-medium [&_b]:text-dim">
        <span>
          Written by <b>{lessonWriter(lesson, agents)}</b>
          {lesson.instanceTaskId === null ? null : (
            <>
              {' · '}from card <b className="font-mono">#{lesson.instanceTaskId}</b>
            </>
          )}
          {' · '}
          {reviewed ?? shortDate(lesson.createdAt)}
        </span>
        {moves.length === 0 || archiving ? null : (
          <span className="ml-auto flex gap-1.5 max-[720px]:ml-0 max-[720px]:w-full">
            {moves.includes('archived') ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={move.isPending}
                className={actionButton}
                onClick={() => setArchiving(true)}
              >
                Archive…
              </Button>
            ) : null}
            {forward.map((to) => (
              <Button
                key={to}
                size="sm"
                variant={to === solid ? 'primary' : 'secondary'}
                disabled={move.isPending}
                className={actionButton}
                onClick={() => send(to)}
              >
                {moveLabels[to]}
              </Button>
            ))}
          </span>
        )}
      </div>
    </article>
  );
};
