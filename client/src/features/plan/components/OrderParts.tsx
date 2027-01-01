import type { BoardPlanPageView } from '@shared/validation/Board';
import type { PlanPlanningView } from '@shared/validation/PlanPlanning';
import type { ReactElement, ReactNode } from 'react';

import { Markdown } from '@/components/ui/Markdown';
import { cx } from '@/lib/cx';

import { shortDate } from '../logic/labels';
import type { PlanNode } from '../logic/tree';
import { planLabel } from '../logic/tree';
import { Glyph, Go as GoLink, Muted } from './Atoms';
import type { Go } from './PaneParts';

/* The parts of a plan's order (PlanPane.tsx): each shows what the plan's records hold and nothing
   they do not. */

export const Sub = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <h4 className="m-0 mt-0.5 text-meta leading-[1.3] font-medium text-faint">{title}</h4>
    {children}
  </div>
);

/** A paragraph the planner wrote, as markdown, or a quiet line when it has not been written. */
export const Paragraph = ({
  text,
  missing,
}: {
  readonly text: string | undefined;
  readonly missing: string;
}): ReactElement =>
  text === undefined || text.trim() === '' ? (
    <Muted>{missing}</Muted>
  ) : (
    <div className="max-w-[75ch] text-fg">
      <Markdown source={text} size="bubble" />
    </div>
  );

const Mark2 = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="font-mono text-[10.5px] leading-[1.3] font-medium tracking-[0.06em] text-faint uppercase">
    {children}
  </span>
);

const Quote = ({ children }: { readonly children: string }): ReactElement => (
  <q className="text-ui leading-[1.5] whitespace-pre-line text-dim">{children}</q>
);

export const hasIntentContext = (
  page: BoardPlanPageView,
  carried: ReadonlyArray<{ node: PlanNode; page: BoardPlanPageView | undefined }>,
): boolean =>
  page.intentReading !== null ||
  carried.some((above) => (above.page?.paragraphs?.intent?.trim() ?? '') !== '');

export const IntentContext = ({
  page,
  carried,
  onGo,
}: {
  readonly page: BoardPlanPageView;
  readonly carried: ReadonlyArray<{ node: PlanNode; page: BoardPlanPageView | undefined }>;
  readonly onGo: Go;
}): ReactElement => {
  const reading = page.intentReading;
  return (
    <>
      {reading === null ? null : (
        <div className="ml-3.5 grid gap-[7px] rounded-control bg-bg px-[13px] py-[11px] shadow-[inset_0_0_0_1px_var(--color-line)]">
          <span className="font-mono text-[10.5px] leading-[1.3] font-medium tracking-[0.06em] text-acc-2 uppercase">
            My reading of your intent
          </span>
          <span className="-mt-[3px] text-meta text-faint">
            The planning agent&apos;s interpretation, not your words
          </span>
          <div className="max-w-[75ch] text-ui leading-[1.55] text-fg">
            <Markdown source={reading.reading} size="bubble" />
          </div>
          {reading.unsure.length === 0 ? null : (
            <>
              <h4 className="m-0 mt-1 text-meta leading-[1.3] font-medium text-dim">
                What I&apos;m not sure about
              </h4>
              <ul className="m-0 grid list-none gap-[5px] p-0">
                {reading.unsure.map((item) => (
                  <li
                    key={item}
                    className="flex gap-2 text-label leading-[1.45] text-dim before:mt-px before:grid before:size-[15px] before:flex-none before:place-items-center before:rounded-round before:font-mono before:text-[10px] before:font-semibold before:text-acc-2 before:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-acc-2)_45%,transparent)] before:content-['?']"
                  >
                    <Markdown source={item} size="inline" />
                  </li>
                ))}
              </ul>
            </>
          )}
          <small className="text-meta text-faint">
            Written by the planning agent · {shortDate(reading.writtenAt)}
          </small>
        </div>
      )}
      {carried.map(({ node, page: above }) => {
        const text = above?.paragraphs?.intent?.trim() ?? '';
        return text === '' ? null : (
          <div key={node.key} className="mt-1 grid gap-1 border-l-2 border-line-tree py-px pl-3">
            <Mark2>
              Carried down from <GoLink onGo={() => onGo(node.key)}>{planLabel(node.plan)}</GoLink>
              {above?.intentSource === 'approved' ? ' · approved by the owner' : ''}
              {above?.intentSource === 'quoted' ? " · the owner's words" : ''}
            </Mark2>
            <Quote>{text}</Quote>
          </div>
        );
      })}
    </>
  );
};

export const Risks = ({
  planning,
}: {
  readonly planning: PlanPlanningView | undefined;
}): ReactElement => {
  const hard = planning?.hardToUndo ?? null;
  if (planning === undefined) {
    return <Muted>Reading what planning recorded…</Muted>;
  }
  if (hard === null) {
    return <Muted>No planning session recorded what is hard to undo for this plan.</Muted>;
  }
  if ('none' in hard) {
    return <Muted>Planning named nothing hard to undo.</Muted>;
  }
  const kinds: Readonly<Record<string, string>> = {
    data: 'Data',
    money: 'Money',
    publishedApi: 'Published API',
  };
  return (
    <>
      <Muted>
        {hard.approved
          ? 'You approved these when the plan was approved. Nothing asks again while it runs.'
          : 'These wait on your approval before the plan goes on.'}
      </Muted>
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {hard.items.map((item) => (
          <li key={item.what} className="grid gap-1.5 rounded-control bg-bg px-3 py-2.5">
            <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
              <b className="min-w-0 flex-[1_1_260px] text-ui leading-[1.4] font-medium">
                {item.what}
              </b>
              <span
                className={cx(
                  'inline-flex flex-none items-center gap-[5px] rounded-chip px-1.5 py-1 text-micro leading-none font-medium whitespace-nowrap',
                  hard.approved ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
                )}
              >
                {hard.approved ? <Glyph name="check" size={11} strokeWidth={2.4} /> : null}
                {hard.approved ? 'Approved at planning' : 'Waiting on your approval'}
              </span>
            </span>
            <span className="text-label leading-[1.5] text-dim">
              <em className="mr-1 text-faint not-italic">Hard to undo</em>
              {kinds[item.kind] ?? item.kind}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
};

export const Review = ({ page }: { readonly page: BoardPlanPageView }): ReactElement => {
  const { aar } = page;
  if (aar === null) {
    return (
      <Muted>
        {page.aarStartedAt === null
          ? 'Not started. The hub asks the leader for it when the last card closes.'
          : `Started ${shortDate(page.aarStartedAt)}. Waiting on the leader's answers.`}
      </Muted>
    );
  }
  const { answers } = aar;
  const quote = (text: string, source: string): ReactElement => (
    <li key={`${source}${text}`} className="grid gap-[3px] border-l-2 border-ok py-px pl-3">
      <q className="text-ui leading-[1.5] text-fg">{text}</q>
      <small className="text-meta text-faint">From the record: {source}</small>
    </li>
  );
  return (
    <>
      {'wentRight' in answers ? (
        <>
          <p className="m-0 text-label text-dim">
            <span className="font-semibold text-ok">Clean.</span> Nothing failed, escalated, blocked
            or ran out of time.
          </p>
          <Sub title="What went right">
            <ul className="m-0 grid list-none gap-2.5 p-0">
              {answers.wentRight.map((item) => (
                <li key={item.what} className="grid gap-1.5">
                  <span className="text-ui text-fg">
                    <b className="font-medium">{item.what}</b>{' '}
                    <span className="text-dim">{item.why}</span>
                  </span>
                  <ul className="m-0 grid list-none p-0">{quote(item.quote, item.source)}</ul>
                </li>
              ))}
            </ul>
          </Sub>
        </>
      ) : (
        <>
          <div className="grid gap-1 text-label text-dim">
            <span>
              <b className="font-medium text-fg">Supposed to happen:</b> {answers.supposed}
            </span>
            <span>
              <b className="font-medium text-fg">What happened:</b> {answers.happened}
            </span>
          </div>
          <Sub title="Why">
            <ul className="m-0 grid list-none gap-2.5 p-0">
              {answers.causes.map((cause) => (
                <li key={cause.cause} className="grid gap-1.5">
                  <span className="text-ui text-fg">{cause.cause}</span>
                  <ul className="m-0 grid list-none p-0">{quote(cause.quote, cause.source)}</ul>
                </li>
              ))}
            </ul>
          </Sub>
          <Sub title="Keep and change">
            <div className="grid gap-1 text-label text-dim">
              {answers.sustain.map((item) => (
                <span key={item.item}>
                  <b className="font-medium text-fg">Keep:</b> {item.item}
                </span>
              ))}
              {answers.improve.map((item) => (
                <span key={item}>
                  <b className="font-medium text-fg">Change:</b> {item}
                </span>
              ))}
            </div>
          </Sub>
        </>
      )}
      <Muted>Recorded by the leader on {shortDate(aar.submittedAt)}.</Muted>
    </>
  );
};
