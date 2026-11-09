import { Banner } from '@/components/ui/Banner';
import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement, ReactNode, Ref } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { KindTag } from '@/components/ui/KindTag';
import { TextArea } from '@/components/ui/TextArea';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { useAgents } from '../../library/api/queries';
import { lessonConflict, useDismissLesson, usePlanTitle } from '../api/queries';
import { lessonReviewer, lessonWriter, targetWord } from '../logic/lessons';
import { DetailHeader } from './DetailParts';
import { LessonDecision } from './DecisionBlock';

const actionButton = 'max-[760px]:flex-1 max-[760px]:py-[13px]';

const hint = 'Dismissing archives the lesson with your reason. It stays readable.';

/** One part of the lesson: a bold heading, and a divider above every part but the first. */
const LessonSection = ({
  title,
  first,
  children,
}: {
  readonly title: string;
  readonly first: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <section
    aria-label={title}
    className={cx('grid min-w-0 gap-1.5', !first && 'border-t border-line-strong pt-4')}
  >
    <h2 className="m-0 text-[14.5px] leading-[1.3] font-semibold text-fg">{title}</h2>
    {children}
  </section>
);

const Prose = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 max-w-[90ch] text-body leading-[1.6] whitespace-pre-wrap text-prose">
    {children}
  </p>
);

interface LessonFooterProps {
  readonly dismissing: boolean;
  readonly reason: string;
  readonly busy: boolean;
  readonly dismissRef: Ref<HTMLButtonElement>;
  readonly onReasonChange: (reason: string) => void;
  readonly onStart: () => void;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}

/** Dismiss, pinned under the detail; once pressed, the reason the lesson is kept with. */
const LessonFooter = ({
  dismissing,
  reason,
  busy,
  dismissRef,
  onReasonChange,
  onStart,
  onCancel,
  onSend,
}: LessonFooterProps): ReactElement => (
  <footer className="grid flex-none gap-3 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
    {dismissing ? (
      <>
        <Field label="Why? The reason is kept with the lesson">
          {(id) => (
            // the box and its grip are two elements, so the focus ring is drawn once over both
            <div className="relative after:pointer-events-none after:absolute after:inset-0 after:rounded-control after:opacity-0 after:ring-2 after:ring-acc after:ring-inset focus-within:after:opacity-100">
              <TextArea
                id={id}
                autoFocus
                prose
                className="focus-within:ring-line!"
                minHeight={78}
                rows={3}
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="Why this lesson won't be acted on"
              />
            </div>
          )}
        </Field>
        <div className="flex items-center justify-end gap-2">
          <span id="dismiss-hint" className="flex-1 text-label text-dim max-[760px]:hidden">
            {hint}
          </span>
          <Button variant="secondary" disabled={busy} onClick={onCancel} className={actionButton}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy || reason.trim() === ''}
            aria-describedby="dismiss-hint"
            onClick={onSend}
            className={actionButton}
          >
            Dismiss lesson
          </Button>
        </div>
      </>
    ) : (
      <div className="flex items-center justify-end gap-2">
        <span id="dismiss-hint" className="flex-1 text-label text-dim max-[760px]:hidden">
          {hint}
        </span>
        <Button ref={dismissRef} variant="danger" onClick={onStart} className={actionButton}>
          Dismiss
        </Button>
      </div>
    )}
  </footer>
);

/** The lesson's parts: each under a bold heading, a divider between them. */
const LessonParts = ({
  lesson,
  plan,
  writer,
  planTitle,
}: {
  readonly lesson: LessonView;
  /** The plan's id as the Inbox names it: "P-4". */
  readonly plan: string;
  readonly writer: string;
  readonly planTitle: string | null;
}): ReactElement => (
  <>
    <LessonSection title="Cause" first>
      <Prose>{lesson.cause}</Prose>
    </LessonSection>
    <LessonSection title="Applies when" first={false}>
      <Prose>{lesson.appliesWhen}</Prose>
    </LessonSection>
    <LessonSection title="Change to make" first={false}>
      <div className="flex flex-wrap items-baseline gap-2 text-ui leading-[1.55] text-prose">
        <Badge>{targetWord(lesson.changeTargetKind)}</Badge>
        <span className="text-[13.5px]">{lesson.changeTarget}</span>
      </div>
    </LessonSection>
    <LessonSection title="Done when" first={false}>
      <Prose>{lesson.endState}</Prose>
    </LessonSection>
    {lesson.cost === null ? null : (
      <LessonSection title="Cost" first={false}>
        <Prose>{lesson.cost}</Prose>
      </LessonSection>
    )}
    <LessonSection title="Where it came from" first={false}>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-[12.5px] text-dim [&_b]:font-medium [&_b]:text-fg">
        <span>
          Plan <b>{planTitle === null ? plan : `${plan} · ${planTitle}`}</b>
        </span>
        {lesson.instanceTaskId === null ? null : (
          <span>
            card <b>#{lesson.instanceTaskId}</b>
          </span>
        )}
        <span>
          written by <b>{writer}</b>
        </span>
      </div>
    </LessonSection>
  </>
);

interface LessonDetailProps {
  readonly lesson: LessonView;
  /** Put the keyboard focus on the title when it opens, as a phone does after the list. */
  readonly focusTitle: boolean;
  readonly onBack: () => void;
  /** The owner dismissed this lesson, so the list's Decided group should be showing it. */
  readonly onDecided: () => void;
}

/**
 * A lesson an after action review wrote and an agent approved: its cause, when it applies, the
 * change to make and how to tell it was made, and a Dismiss that archives it with the owner's
 * reason. The parent keys it by lesson, so a reason being written and a stale notice belong to one
 * lesson. The plan it came from is plain text: no page for a plan exists yet.
 */
export const LessonDetail = ({
  lesson,
  focusTitle,
  onBack,
  onDecided,
}: LessonDetailProps): ReactElement => {
  const dismiss = useDismissLesson();
  const agents = useAgents().data;
  const planTitle = usePlanTitle(lesson.fromPlanId);
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  const [fresh, setFresh] = useState(false);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    if (dismissing && bodyRef.current !== null) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
    if (!dismissing && cancelled.current) {
      cancelled.current = false;
      dismissRef.current?.focus();
    }
  }, [dismissing]);

  // the confirmation and the stale notice sit at the top; the reason box scrolled the body away
  useEffect(() => {
    if ((fresh || stale) && bodyRef.current !== null) {
      bodyRef.current.scrollTop = 0;
    }
  }, [fresh, stale]);

  useEffect(() => {
    if (focusTitle) {
      titleRef.current?.focus();
    }
  }, [focusTitle]);

  const open = lesson.status === 'approved';
  const dismissed = lesson.status === 'archived' && lesson.reviewedByKind === 'owner';
  const trimmed = reason.trim();
  const plan = `P-${lesson.fromPlanId}`;
  const planLine = planTitle === null ? plan : `${plan} ${planTitle}`;
  const writer = lessonWriter(lesson, agents);

  const send = (): void => {
    if (trimmed === '') {
      return;
    }
    setProblem(null);
    dismiss.mutate(
      { lesson, reason: trimmed },
      {
        onSuccess: () => {
          setFresh(true);
          setStale(false);
          setDismissing(false);
          setReason('');
          onDecided();
          titleRef.current?.focus();
        },
        onError: (error) => {
          // a 409 swapped the fresh lesson in; the reason stays for another try
          if (lessonConflict(error) !== null) {
            setStale(true);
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
        title={lesson.class}
        tags={
          <>
            <KindTag kind="lesson" />
            <Badge>{plan}</Badge>
            {lesson.instanceTaskId === null ? null : <Badge>#{lesson.instanceTaskId}</Badge>}
            {stale && open ? <Badge tone="warn">Stale</Badge> : null}
            {dismissed ? <Badge tone="crit">Dismissed</Badge> : null}
          </>
        }
        meta={
          <>
            {open || dismissed ? (
              <>
                {open ? 'Approved by ' : 'Dismissed by '}
                <b className="font-semibold text-fg">
                  {open ? lessonReviewer(lesson, agents) : 'you'}
                </b>
              </>
            ) : (
              `Now ${lesson.status}`
            )}
            {' · '}from plan {planLine}
          </>
        }
      />
      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 content-start gap-[22px] overflow-auto px-5 pt-[18px] pb-7 max-[760px]:gap-5 max-[760px]:px-4 max-[760px]:pt-4 max-[760px]:pb-6"
      >
        {fresh && dismissed ? (
          <Banner tone="neutral">
            <b>Dismissed.</b> The lesson is archived with your reason.
          </Banner>
        ) : null}
        {stale ? (
          <Banner tone="warn" role="note">
            <b>This lesson changed since you opened it.</b> Showing the current version.
          </Banner>
        ) : null}
        {problem === null ? null : (
          <Banner tone="warn" role="alert">
            {problem}
          </Banner>
        )}
        {dismissed ? <LessonDecision lesson={lesson} /> : null}
        <LessonParts lesson={lesson} plan={plan} writer={writer} planTitle={planTitle} />
      </div>
      {open ? (
        <LessonFooter
          dismissing={dismissing}
          reason={reason}
          busy={dismiss.isPending}
          dismissRef={dismissRef}
          onReasonChange={setReason}
          onStart={() => setDismissing(true)}
          onCancel={() => {
            cancelled.current = true;
            setDismissing(false);
            setReason('');
          }}
          onSend={send}
        />
      ) : null}
    </>
  );
};
