import type { AarItemKind } from '@shared/validation/Aar';
import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { LedgerItem, LedgerSection } from '../logic/reviewsView';
import { itemTag, quoteIsCause, sectionTitles, visibleInPlan } from '../logic/ledger';
import type { LessonShow } from '../logic/ledger';
import { useLessonsActions } from './lessonsContext';
import { LessonRow } from './LessonRow';

export const Section = ({
  title,
  count,
  children,
}: {
  readonly title: string;
  readonly count: number | null;
  readonly children: ReactNode;
}): ReactElement => (
  <section aria-label={title} className="grid gap-0">
    <h4 className="m-0 mb-1 flex items-baseline gap-2 border-b border-line pb-1.5 text-small leading-normal font-semibold text-dim">
      {title}
      {count === null ? null : <span className="font-mono font-normal text-faint">{count}</span>}
    </h4>
    {children}
  </section>
);

const Quote = ({
  quote,
  source,
  cause,
}: {
  readonly quote: string;
  readonly source: string | null;
  readonly cause: boolean;
}): ReactElement => (
  <div className={cx('grid gap-1 border-l-2 py-px pl-2.5', cause ? 'border-crit' : 'border-ok')}>
    <q className="font-mono text-small leading-[1.55] [overflow-wrap:anywhere] text-prose">
      {quote}
    </q>
    {source === null ? null : (
      <small className="text-micro leading-none text-faint">From the record · {source}</small>
    )}
  </div>
);

const LedgerRow = ({
  kind,
  item,
  show,
}: {
  readonly kind: AarItemKind;
  readonly item: LedgerItem;
  readonly show: LessonShow;
}): ReactElement => {
  const actions = useLessonsActions();
  const shown = item.lessons.filter((lesson) => visibleInPlan(lesson, show));
  const hidden = item.lessons.length - shown.length;
  return (
    <div className="grid gap-3 border-b border-line py-3 @min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] @min-[900px]:gap-6">
      <div className="grid min-w-0 content-start gap-1.5">
        <p className="m-0 max-w-[72ch] text-ui leading-[1.55] text-fg">
          <span className="mr-1.5 font-mono text-micro leading-normal font-medium text-dim">
            {itemTag(kind, item.number)}
          </span>
          {item.text}
          {item.why === null ? null : <span className="text-dim"> {item.why}</span>}
        </p>
        {item.quote === null ? null : (
          <Quote quote={item.quote} source={item.source} cause={quoteIsCause(kind)} />
        )}
      </div>
      <div className="relative grid min-w-0 gap-2 @max-[899px]:border-l @max-[899px]:border-dashed @max-[899px]:border-line-strong @max-[899px]:pl-3.5 @max-[899px]:empty:hidden">
        {shown.map((lesson: LessonView) => (
          <LessonRow key={lesson.id} lesson={lesson} />
        ))}
        {hidden > 0 ? (
          <span className="pt-0.5 text-label leading-normal text-faint">
            {hidden} decided lesson{hidden === 1 ? '' : 's'} hidden.{' '}
            <button
              type="button"
              className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-label leading-normal text-acc"
              onClick={actions.showAllLessons}
            >
              Show all lessons
            </button>
          </span>
        ) : null}
        {shown.length === 0 && hidden === 0 ? (
          <span className="pt-0.5 text-label leading-normal text-faint">
            No lesson written for this.
          </span>
        ) : null}
      </div>
    </div>
  );
};

export const ReviewLedger = ({
  section,
  show,
}: {
  readonly section: LedgerSection;
  readonly show: LessonShow;
}): ReactElement => (
  <Section title={sectionTitles[section.kind]} count={section.items.length}>
    <div
      aria-hidden="true"
      className="hidden gap-6 pt-1.5 text-micro leading-normal text-faint @min-[900px]:grid @min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
    >
      <span>From the review</span>
      <span>Lessons it produced</span>
    </div>
    {section.items.map((item) => (
      <LedgerRow key={item.number} kind={section.kind} item={item} show={show} />
    ))}
  </Section>
);
