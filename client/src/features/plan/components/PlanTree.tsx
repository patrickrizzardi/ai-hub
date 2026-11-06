import type { KeyboardEvent, ReactElement } from 'react';

import { isWaiting, statusLabels } from '@/lib/cards';
import { cx } from '@/lib/cx';

import { StatusDot } from '../../board/components/Atoms';
import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';
import type { NodeKey, PlanTree as Tree, TreeNode } from '../logic/tree';
import { cardsUnder, isVerifying, planLabel, progressOf } from '../logic/tree';
import { Glyph, NowTag, Spin, StepCheck } from './Atoms';

/*
 * The left of the Plan tab: the plan tree, from each top plan down to every step. The picked item's
 * row is marked as the one being viewed, and the rows and guide lines from it up to its top plan are
 * lit, so the chain reads at a glance.
 */

export interface TreeState {
  readonly tree: Tree;
  readonly open: ReadonlySet<NodeKey>;
  readonly selected: NodeKey | null;
  /** The picked item and every item above it. */
  readonly chain: ReadonlySet<NodeKey>;
  /** The items before a chain item among its siblings: the guide line passes them on its way down. */
  readonly pass: ReadonlySet<NodeKey>;
  /** Null shows everything; a set shows only those items (the Live now filter). */
  readonly only: ReadonlySet<NodeKey> | null;
  readonly onToggle: (key: NodeKey) => void;
  readonly onPick: (key: NodeKey) => void;
  /** Hands each row's element over, so the tab can bring the picked one into view. */
  readonly rowRef: (key: NodeKey, row: HTMLElement | null) => void;
}

const youTag = (
  <span className="rounded-chip bg-warn-soft px-[5px] py-[3px] text-[10px] leading-none font-semibold text-warn">
    you
  </span>
);

const count = (text: string, title?: string): ReactElement => (
  <span title={title} className="font-mono text-[10.5px] leading-none font-medium text-faint">
    {text}
  </span>
);

/** The markers at a row's end: who it waits on, what is checking it, how far it is, its status. */
const Markers = ({
  node,
  tree,
}: {
  readonly node: TreeNode;
  readonly tree: Tree;
}): ReactElement => {
  if (node.kind === 'step') {
    return (
      <span className="inline-flex flex-none items-center gap-[5px]">
        {node.state === 'now' ? <NowTag>now</NowTag> : null}
      </span>
    );
  }
  if (node.kind === 'plan') {
    const progress = progressOf(cardsUnder(tree, node.key));
    return (
      <span className="inline-flex flex-none items-center gap-[5px]">
        {progress.waiting > 0 ? youTag : null}
        {progress.verifying > 0 ? (
          <span title="Being verified" className="inline-flex text-st-needs-review">
            <Spin />
          </span>
        ) : null}
        {progress.total > 0 ? count(`${progress.done}/${progress.total}`) : null}
        <span title={statusLabels[node.plan.status]} className="inline-flex">
          <StatusDot status={node.plan.status} />
        </span>
      </span>
    );
  }
  const { card } = node;
  const steps = node.children.flatMap((child) => {
    const step = tree.nodes.get(child);
    return step?.kind === 'step' ? [step] : [];
  });
  return (
    <span className="inline-flex flex-none items-center gap-[5px]">
      {isWaiting(card) ? youTag : null}
      {card.failedVerifications > 0 && card.status !== 'done' ? (
        <span
          title="Failed verification"
          className="font-mono text-[10.5px] leading-none font-medium text-crit"
        >
          {card.failedVerifications}/{VERIFY_FAIL_LIMIT}
        </span>
      ) : null}
      {isVerifying(card) ? (
        <span title="Being verified" className="inline-flex text-st-needs-review">
          <Spin />
        </span>
      ) : null}
      {steps.length > 0
        ? count(`${steps.filter((step) => step.state === 'done').length}/${steps.length}`)
        : null}
      <span title={statusLabels[card.status]} className="inline-flex">
        <StatusDot status={card.status} />
      </span>
    </span>
  );
};

const labelOf = (node: TreeNode): string | null => {
  if (node.kind === 'plan') {
    return planLabel(node.plan);
  }
  return node.kind === 'card' ? `#${node.card.id}` : null;
};

const titleOf = (node: TreeNode): string => {
  if (node.kind === 'plan') {
    return node.plan.title;
  }
  return node.kind === 'card' ? node.card.title : node.step.text;
};

/** How a row's title reads for its kind and state. */
const titleTone = (node: TreeNode): string => {
  if (node.kind === 'plan') {
    return 'font-semibold';
  }
  if (node.kind === 'card') {
    return ['done', 'backlog', 'queued'].includes(node.card.status) ? 'text-dim' : '';
  }
  if (node.state === 'done') {
    return 'text-label text-faint';
  }
  return node.state === 'now' ? 'text-label text-fg' : 'text-label text-dim';
};

/** The open and close control before a row with something under it. */
const Toggle = ({
  open,
  onToggle,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement => (
  <button
    type="button"
    aria-label="Show or hide what sits under it"
    aria-expanded={open}
    onClick={(event) => {
      event.stopPropagation();
      onToggle();
    }}
    className="grid size-[22px] flex-none place-items-center rounded-chip border-0 bg-transparent p-0 text-faint hover:bg-surface-3 hover:text-fg max-[720px]:h-9 max-[720px]:w-7"
  >
    <Glyph
      name="chevron"
      className={cx('transition-transform duration-[120ms]', open && 'rotate-90')}
    />
  </button>
);

const labelBase = 'flex-none font-mono text-[10.5px] leading-none font-medium whitespace-nowrap';

const labelTone = (node: TreeNode, picked: boolean, inChain: boolean): string => {
  if (picked) {
    return 'text-acc-2';
  }
  return node.kind === 'plan' || inChain ? 'text-acc' : 'text-faint';
};

/** One row: the toggle, the label and title, the viewing mark of the picked one, its markers. */
const Row = ({
  node,
  state,
  isOpen,
}: {
  readonly node: TreeNode;
  readonly state: TreeState;
  readonly isOpen: boolean;
}): ReactElement => {
  const picked = state.selected === node.key;
  const inChain = state.chain.has(node.key);
  const label = labelOf(node);
  const title = titleOf(node);
  const { tree } = state;
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      state.onPick(node.key);
    }
  };
  return (
    <div
      ref={(row) => state.rowRef(node.key, row)}
      role="button"
      tabIndex={0}
      title={title}
      onClick={() => state.onPick(node.key)}
      onKeyDown={onKey}
      className={cx(
        'flex min-h-[30px] min-w-0 cursor-pointer items-center gap-[7px] rounded-control py-[3px] pr-1.5 pl-0.5 max-[720px]:min-h-11 max-[720px]:pl-0',
        picked
          ? 'bg-[color-mix(in_srgb,var(--color-acc)_22%,var(--color-surface))] shadow-[inset_3px_0_0_var(--color-acc),inset_0_0_0_1px_color-mix(in_srgb,var(--color-acc)_55%,transparent)]'
          : cx('hover:bg-surface-2', inChain && 'bg-acc-wash'),
      )}
    >
      {node.children.length > 0 ? (
        <Toggle open={isOpen} onToggle={() => state.onToggle(node.key)} />
      ) : (
        <span aria-hidden="true" className="size-[22px] flex-none max-[720px]:w-7" />
      )}
      {node.kind === 'step' ? <StepCheck state={node.state} /> : null}
      {label === null ? null : (
        <span className={cx(labelBase, labelTone(node, picked, inChain))}>{label}</span>
      )}
      <span
        className={cx(
          'min-w-0 flex-1 overflow-hidden text-ui leading-[1.5] text-ellipsis whitespace-nowrap',
          titleTone(node),
          picked && 'font-semibold text-fg',
        )}
      >
        {title}
      </span>
      {picked ? (
        <span className="inline-flex flex-none items-center gap-1 rounded-chip bg-acc px-[5px] py-[3px] font-mono text-[10px] leading-none font-semibold tracking-[0.02em] text-on-acc">
          <Glyph name="eye" size={11} strokeWidth={2.2} />
          viewing
        </span>
      ) : null}
      <Markers node={node} tree={tree} />
    </div>
  );
};

const Item = ({
  k,
  state,
}: {
  readonly k: NodeKey;
  readonly state: TreeState;
}): ReactElement | null => {
  const { tree, open, selected, chain, pass, only } = state;
  const node = tree.nodes.get(k);
  if (node === undefined || (only !== null && !only.has(k))) {
    return null;
  }
  const kids = node.children.filter((child) => only === null || only.has(child));
  const opens = node.children.length > 0;
  const isOpen = opens && open.has(k);
  const picked = selected === k;
  const label = labelOf(node);
  const title = titleOf(node);
  return (
    <li
      role="treeitem"
      aria-label={label === null ? title : `${label} ${title}`}
      aria-current={picked ? 'true' : undefined}
      aria-selected={picked}
      {...(opens ? { 'aria-expanded': isOpen } : {})}
      data-chain={chain.has(k) ? '' : undefined}
      data-pass={pass.has(k) ? '' : undefined}
      className={cx(
        'relative [--mid:15px] max-[720px]:[--mid:22px]',
        // the guide line down the left of a group, and the tick across to this row
        'in-[ul[role=group]]:before:absolute in-[ul[role=group]]:before:top-0 in-[ul[role=group]]:before:bottom-0 in-[ul[role=group]]:before:-left-3.5 in-[ul[role=group]]:before:w-px in-[ul[role=group]]:before:bg-line-tree in-[ul[role=group]]:before:content-[""] max-[720px]:in-[ul[role=group]]:before:-left-2',
        'in-[ul[role=group]]:last:before:bottom-auto in-[ul[role=group]]:last:before:h-(--mid)',
        'in-[ul[role=group]]:after:absolute in-[ul[role=group]]:after:top-(--mid) in-[ul[role=group]]:after:-left-3.5 in-[ul[role=group]]:after:h-px in-[ul[role=group]]:after:w-[11px] in-[ul[role=group]]:after:bg-line-tree in-[ul[role=group]]:after:content-[""] max-[720px]:in-[ul[role=group]]:after:-left-2 max-[720px]:in-[ul[role=group]]:after:w-1.5',
        'data-pass:before:bg-acc!',
        'data-chain:before:bg-[linear-gradient(var(--color-acc)_0_var(--mid),var(--color-line-tree)_var(--mid))]! data-chain:after:bg-acc! data-chain:last:before:bg-acc!',
      )}
    >
      <Row node={node} state={state} isOpen={isOpen} />
      {isOpen ? (
        <ul
          role="group"
          className="m-0 ml-[13px] list-none py-0 pr-0 pl-3.5 max-[720px]:ml-3.5 max-[720px]:pl-2"
        >
          {kids.length === 0 ? (
            <li className="py-1.5 pr-1.5 pl-7 text-small text-faint">Nothing under it yet.</li>
          ) : (
            kids.map((child) => <Item key={child} k={child} state={state} />)
          )}
        </ul>
      ) : null}
    </li>
  );
};

export const PlanTree = ({ state }: { readonly state: TreeState }): ReactElement => (
  <ul role="tree" aria-label="Plan, from the big plan to each step" className="m-0 list-none p-0">
    {state.tree.roots.map((root) => (
      <Item key={root} k={root} state={state} />
    ))}
  </ul>
);
