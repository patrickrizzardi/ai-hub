import type { BoardPlanPageView } from '@shared/validation/Board';
import type { ReactElement } from 'react';

import { ItemId } from '@/components/ui/ItemId';
import { plural } from '@/lib/words';

import { deliversOf, headlineOf, levelWord } from '../logic/labels';
import type { LineOfEffort } from '../logic/lines';
import type { PlanNode } from '../logic/tree';
import { planLabel } from '../logic/tree';
import { Go as GoLink, NoIntentTag, StateMark } from './Atoms';
import type { Go } from './PaneParts';

const sourceWords = {
  approved: 'approved by the owner',
  quoted: "the owner's words",
} as const;

const Fact = ({
  term,
  children,
}: {
  readonly term: string;
  readonly children: ReactElement | string;
}): ReactElement => (
  <div>
    <dt className="mb-[5px] text-small text-dim">{term}</dt>
    <dd className="m-0 text-ui leading-[1.4] text-fg">{children}</dd>
  </div>
);

export const PlanHead = ({
  node,
  parent,
  parentLines,
  waiting,
  page,
  onGo,
}: {
  readonly node: PlanNode;
  readonly parent: PlanNode | undefined;
  readonly parentLines: ReadonlyArray<LineOfEffort> | null;
  readonly waiting: number;
  readonly page: BoardPlanPageView | undefined;
  readonly onGo: Go;
}): ReactElement => {
  const { plan } = node;
  const headline = headlineOf(plan);
  const line = parentLines?.find((one) => one.key === plan.lineKey);
  const source = page?.intentSource ?? null;
  return (
    <header className="border-b border-line px-5 pt-4 pb-4 max-[720px]:px-4">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-small text-dim">
        <ItemId id={plan.id} kind="plan" />
        <span aria-hidden="true">·</span>
        <span>{levelWord(plan)}</span>
        {waiting > 0 ? (
          <span
            title={`${plural(waiting, 'card')} ${waiting === 1 ? 'waits' : 'wait'} on you`}
            className="rounded-chip bg-warn-soft px-[5px] py-[3px] text-[10.5px] leading-none font-semibold text-warn"
          >
            you
          </span>
        ) : null}
      </div>
      <p className="m-0 mb-1.5 text-small font-medium text-dim">
        Intent{source === null ? '' : ` · ${sourceWords[source]}`}
      </p>
      <h2
        className={
          headline.written
            ? 'm-0 mb-4 max-w-[62ch] text-[clamp(16px,14px+1.1cqi,22px)] leading-[1.3] font-semibold text-balance'
            : 'm-0 mb-4 max-w-[62ch] text-[clamp(16px,14px+1.1cqi,22px)] leading-[1.3] font-semibold text-dim'
        }
      >
        {headline.text}
        {headline.written ? null : (
          <>
            {' '}
            <NoIntentTag />
          </>
        )}
      </h2>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-5 gap-y-3">
        <Fact term="Status">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StateMark state={plan.rollup.state} />
            <span className="font-mono text-micro text-faint tabular-nums">
              {plan.rollup.cards === 0
                ? 'No cards yet'
                : `${plan.rollup.cardsDone} of ${plural(plan.rollup.cards, 'card')} done`}
            </span>
          </span>
        </Fact>
        <Fact term="Delivers">{deliversOf(plan)}</Fact>
        <Fact term="Part of">
          {parent === undefined ? (
            <span className="text-dim">Not linked to a bigger plan</span>
          ) : (
            <>
              <GoLink
                onGo={() => onGo(parent.key)}
                className="shadow-[inset_0_-1px_0_var(--color-acc-dash)]"
              >
                {planLabel(parent.plan)}
              </GoLink>
              {plan.lineKey === null
                ? ', no line named'
                : `, line ${plan.lineKey}${line === undefined ? '' : `: ${line.goal}`}`}
            </>
          )}
        </Fact>
      </dl>
    </header>
  );
};
