import type { BoardPlanPageView } from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { isWaiting, statusLabels } from '@/lib/cards';
import { cx } from '@/lib/cx';
import { plural } from '@/lib/words';

import { cardState } from '../logic/filter';
import { deliversOf, headlineOf, levelWord } from '../logic/labels';
import type { LineOfEffort } from '../logic/lines';
import { linesOf } from '../logic/lines';
import { childPlansOf } from '../logic/outline';
import type { CardNode, PlanNode, PlanTree } from '../logic/tree';
import { planLabel } from '../logic/tree';
import { Glyph, Muted, StateMark } from './Atoms';
import { Paragraph } from './OrderParts';
import type { Go } from './PaneParts';

const cardsOf = (tree: PlanTree, node: PlanNode): Array<CardNode> =>
  node.children.flatMap((child) => {
    const found = tree.nodes.get(child);
    return found?.kind === 'card' ? [found] : [];
  });

const CardLine = ({ node, onGo }: { readonly node: CardNode; readonly onGo: Go }): ReactElement => {
  const { card } = node;
  return (
    <button
      type="button"
      onClick={() => onGo(node.key)}
      className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-0 border-t border-line bg-transparent py-[7px] text-left text-ui text-fg first:border-t-0 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
    >
      <span className="font-mono text-micro text-dim tabular-nums">#{card.id}</span>
      <span className="leading-[1.4]">
        {card.title}
        {card.status === 'done' || card.status === 'cancelled' ? null : (
          <small className="mt-0.5 block text-small text-faint">
            {statusLabels[card.status]}
            {isWaiting(card) ? ' · waits on you' : ''}
          </small>
        )}
      </span>
      <StateMark state={card.status === 'cancelled' ? 'cancelled' : cardState(card)} />
    </button>
  );
};

const ChildPlan = ({
  tree,
  node,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: PlanNode;
  readonly onGo: Go;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const { plan } = node;
  const cards = cardsOf(tree, node);
  return (
    <div
      className={cx(
        'mt-1 rounded-control bg-region shadow-[inset_0_0_0_1px_var(--color-line)]',
        open && 'shadow-[inset_0_0_0_1px_var(--color-line-strong)]',
      )}
    >
      <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-2 py-1.5 pr-2 pl-1 text-ui @max-[520px]:grid-cols-[auto_auto_minmax(0,1fr)]">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} ${planLabel(plan)} here`}
          onClick={() => setOpen(!open)}
          className="grid size-6 cursor-pointer place-items-center rounded-chip border-0 bg-transparent text-dim hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-acc max-[639px]:size-9"
        >
          <Glyph
            name="chevron"
            size={12}
            className={cx(
              'motion-safe:transition-transform motion-safe:duration-[120ms]',
              open && 'rotate-90',
            )}
          />
        </button>
        <span className="font-mono text-micro text-dim tabular-nums">{planLabel(plan)}</span>
        <span className="min-w-0 leading-[1.4]">{headlineOf(plan).text}</span>
        <span className="inline-flex items-center gap-2 @max-[520px]:col-start-3">
          <StateMark state={plan.rollup.state} />
          {plan.rollup.cards > 0 ? (
            <span
              title={`${plan.rollup.cardsDone} of ${plural(plan.rollup.cards, 'card')} done`}
              className="font-mono text-micro text-faint tabular-nums"
            >
              {plan.rollup.cardsDone}/{plan.rollup.cards}
            </span>
          ) : null}
        </span>
      </div>
      {open ? (
        <div className="pr-3 pb-3 pl-[38px] @max-[520px]:pl-3">
          <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-small text-fg">
            <span>
              <em className="mr-1 text-dim not-italic">Delivers</em>
              {deliversOf(plan)}
            </span>
            <span>
              <em className="mr-1 text-dim not-italic">Level</em>
              {levelWord(plan)}
            </span>
          </div>
          {cards.map((card) => (
            <CardLine key={card.key} node={card} onGo={onGo} />
          ))}
          <button
            type="button"
            onClick={() => onGo(node.key)}
            className="mt-2 inline-block cursor-pointer border-0 bg-transparent p-0 text-label text-acc shadow-[inset_0_-1px_0_var(--color-acc-dash)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
          >
            Open {planLabel(plan)} ›
          </button>
        </div>
      ) : null}
    </div>
  );
};

const LineBlock = ({
  line,
  children,
  tree,
  onGo,
}: {
  readonly line: LineOfEffort;
  readonly children: ReadonlyArray<PlanNode>;
  readonly tree: PlanTree;
  readonly onGo: Go;
}): ReactElement => (
  <div className="border-t border-line py-3 first:border-t-0 first:pt-0">
    <div className="flex flex-wrap items-baseline gap-2">
      <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] font-mono text-micro leading-none font-semibold text-fg">
        {line.key}
      </span>
      <span className="text-ui leading-[1.4] font-semibold">{line.goal}</span>
      {line.after.length === 0 ? null : (
        <span className="text-small text-dim">after {line.after.join(', ')}</span>
      )}
    </div>
    {line.exit.length === 0 ? null : (
      <p className="mt-1 mb-2 text-small leading-[1.45] text-dim">
        Done when: {line.exit.join('; ')}
      </p>
    )}
    {children.length === 0 ? (
      <p className="mt-1 mb-0 rounded-control border border-dashed border-line-strong px-3 py-2 text-small text-faint">
        No plan opened on this line yet.
      </p>
    ) : (
      children.map((child) => <ChildPlan key={child.key} tree={tree} node={child} onGo={onGo} />)
    )}
  </div>
);

const ExecutionSection = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section
    data-section="exe"
    className="@container grid gap-2.5 border-b border-line px-5 py-4 max-[720px]:px-4"
  >
    <h3 className="m-0 text-small font-medium text-dim">{title}</h3>
    {children}
  </section>
);

export const ExecutionPart = ({
  tree,
  node,
  page,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: PlanNode;
  readonly page: BoardPlanPageView | undefined;
  readonly onGo: Go;
}): ReactElement => {
  const kids = childPlansOf(tree, node);
  const cards = cardsOf(tree, node);
  const strategic = node.plan.level === 'strategic';
  const lines = strategic ? linesOf(page) : null;
  if (strategic && lines !== null) {
    const known = new Set(lines.map((line) => line.key));
    const loose = kids.filter((kid) => kid.plan.lineKey === null || !known.has(kid.plan.lineKey));
    return (
      <ExecutionSection
        title={`Execution · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} of effort, ${plural(kids.length, 'plan')} on them`}
      >
        {lines.map((line) => (
          <LineBlock key={line.key} line={line} tree={tree} onGo={onGo}>
            {kids.filter((kid) => kid.plan.lineKey === line.key)}
          </LineBlock>
        ))}
        {loose.length === 0 ? null : (
          <div className="border-t border-line pt-3">
            <p className="m-0 text-ui font-semibold">Under this plan, no line named</p>
            {loose.map((kid) => (
              <ChildPlan key={kid.key} tree={tree} node={kid} onGo={onGo} />
            ))}
          </div>
        )}
      </ExecutionSection>
    );
  }
  const title =
    kids.length === 0 && cards.length === 0
      ? 'Execution'
      : `Execution · ${plural(kids.length, 'plan')} under it${cards.length === 0 ? '' : `, then ${plural(cards.length, 'card')}`}`;
  return (
    <ExecutionSection title={title}>
      {strategic && page === undefined ? <Muted>Reading the plan…</Muted> : null}
      {strategic || page?.paragraphs?.execution === undefined ? null : (
        <Paragraph text={page.paragraphs.execution} missing="" />
      )}
      {kids.length === 0 && cards.length === 0 ? <Muted>Nothing filed under it yet.</Muted> : null}
      <div>
        {kids.map((kid) => (
          <ChildPlan key={kid.key} tree={tree} node={kid} onGo={onGo} />
        ))}
        {cards.map((card) => (
          <CardLine key={card.key} node={card} onGo={onGo} />
        ))}
      </div>
    </ExecutionSection>
  );
};
