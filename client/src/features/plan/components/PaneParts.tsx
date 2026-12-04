import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { StatusPill } from '../../board/components/Atoms';
import { planKind } from '../logic/labels';
import type { NodeKey, PlanTree, TreeNode } from '../logic/tree';
import { cardsUnder, chainOf, planLabel, progressOf } from '../logic/tree';
import type { LadderRung } from './Atoms';
import { Ladder, Prog, Section } from './Atoms';

/* What the plan, card and step panes share: the header, the ladder, the link out to the Board. */

export type Go = (key: NodeKey) => void;

/** The pane's header: the eyebrow over the title, the status line, the actions. */
export const PaneHead = ({
  eyebrow,
  title,
  titleId,
  meta,
  actions,
  children,
}: {
  readonly eyebrow: string;
  readonly title: string;
  /** The item's id, as ItemId's header form, right after the title. */
  readonly titleId?: ReactNode;
  readonly meta: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}): ReactElement => (
  <header className="grid gap-2 border-b border-line px-[18px] pt-4 pb-3.5 max-[720px]:px-4">
    <span className="font-mono text-[10.5px] leading-[1.3] font-medium tracking-[0.1em] text-acc uppercase">
      {eyebrow}
    </span>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
      <h2 className="m-0 text-[19px] leading-[1.3] font-semibold tracking-[-0.01em]">{title}</h2>
      {titleId}
    </div>
    <div className="flex flex-wrap items-center gap-1.5">{meta}</div>
    {children}
    {actions === undefined ? null : <div className="mt-1 flex flex-wrap gap-2">{actions}</div>}
  </header>
);

/** The ghost button that opens a card on the Board, where it is acted on. */
export const BoardLink = ({
  cardId,
  children,
}: {
  readonly cardId: number;
  readonly children: ReactNode;
}): ReactElement => (
  <Link
    to={`/board?card=${cardId}`}
    className="inline-flex items-center gap-[7px] rounded-control bg-surface-2 px-2.5 py-[7px] text-label leading-none font-medium whitespace-nowrap text-fg no-underline shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-hover"
  >
    {children}
  </Link>
);

const rungOf = (tree: PlanTree, node: TreeNode, me: boolean, onGo: Go): LadderRung => {
  const go = (): void => onGo(node.key);
  if (node.kind === 'plan') {
    const progress = progressOf(cardsUnder(tree, node.key));
    return {
      key: node.key,
      status: node.plan.status,
      kind: planKind(node.plan, planLabel(node.plan)),
      name: node.plan.title,
      aside: (
        <Prog progress={progress} className="text-micro">
          {progress.done}/{progress.total}
        </Prog>
      ),
      me,
      onGo: go,
    };
  }
  if (node.kind === 'card') {
    return {
      key: node.key,
      status: node.card.status,
      kind: `Card #${node.card.id}`,
      name: node.card.title,
      aside: <StatusPill status={node.card.status} />,
      me,
      onGo: go,
    };
  }
  const words = { done: 'Done', now: 'Ticking now', todo: 'To do' } as const;
  return {
    key: node.key,
    status: node.state === 'done' ? 'done' : 'inProgress',
    kind: `Step ${node.index} of ${node.of}`,
    name: node.step.text,
    aside: (
      <span className="font-mono text-[10.5px] leading-none font-medium text-faint">
        {words[node.state]}
      </span>
    ),
    me,
    onGo: go,
  };
};

/** "Where it sits": the item's chain from its top plan down, each rung picking that item. */
export const WhereItSits = ({
  tree,
  node,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: TreeNode;
  readonly onGo: Go;
}): ReactElement => (
  <Section title="Where it sits">
    <Ladder
      rungs={chainOf(tree, node.key)
        .reverse()
        .map((rung) => rungOf(tree, rung, rung.key === node.key, onGo))}
    />
  </Section>
);
