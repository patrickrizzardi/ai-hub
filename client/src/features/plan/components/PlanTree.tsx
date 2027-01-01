import type { CSSProperties, KeyboardEvent, ReactElement } from 'react';
import { Fragment } from 'react';

import type { BoardPlanView } from '@shared/validation/Board';

import { isWaiting } from '@/lib/cards';
import { cx } from '@/lib/cx';
import { plural } from '@/lib/words';

import type { FilterView } from '../logic/filter';
import { cardState } from '../logic/filter';
import { failedRoundsShort } from '../logic/failedRounds';
import { headlineOf, levelWord } from '../logic/labels';
import { openableChildren, outlineOf } from '../logic/outline';
import type { CardNode, NodeKey, PlanNode, PlanTree as Tree, StepNode } from '../logic/tree';
import { cardsUnder, chainOf, isVerifying, progressOf } from '../logic/tree';
import { Glyph, NoIntentTag, NowTag, Spin, StateMark, StepCheck } from './Atoms';

export interface TreeState {
  readonly tree: Tree;
  readonly open: ReadonlySet<NodeKey>;
  readonly selected: NodeKey | null;
  readonly withCards: boolean;
  readonly view: FilterView | null;
  readonly numbers: ReadonlyMap<NodeKey, string>;
  readonly lineCounts: ReadonlyMap<NodeKey, number>;
  readonly onToggle: (key: NodeKey) => void;
  readonly onPick: (key: NodeKey) => void;
  readonly rowRef: (key: NodeKey, row: HTMLElement | null) => void;
}

const numberColour = (selected: boolean, context: boolean, chapter: boolean): string => {
  if (selected) return 'text-acc';
  if (context) return 'text-faint';
  return chapter ? 'text-fg' : 'text-dim';
};

const youTag = (waiting: number): ReactElement => (
  <span
    title={`${plural(waiting, 'card')} ${waiting === 1 ? 'waits' : 'wait'} on you`}
    className="rounded-chip bg-warn-soft px-[5px] py-[3px] text-[10.5px] leading-none font-semibold text-warn"
  >
    you
  </span>
);

const fraction = (done: number, total: number): ReactElement => (
  <span
    title={`${done} of ${plural(total, 'card')} done`}
    className="font-mono text-micro leading-none font-medium whitespace-nowrap text-faint tabular-nums"
  >
    {done}/{total}
  </span>
);

const Toggle = ({
  label,
  open,
  onToggle,
}: {
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement => (
  <button
    type="button"
    aria-label={label}
    aria-expanded={open}
    onClick={(event) => {
      event.stopPropagation();
      onToggle();
    }}
    className="grid size-[22px] flex-none cursor-pointer place-items-center rounded-chip border-0 bg-transparent p-0 text-faint hover:bg-surface-3 hover:text-fg max-[639px]:h-9 max-[639px]:w-7"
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
);

const rowBase =
  'grid min-w-0 cursor-pointer grid-cols-[22px_3.2em_minmax(0,1fr)_auto] items-start gap-2 rounded-control py-[7px] pr-2 pl-[calc(var(--depth)*20px+2px)] hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc @max-[420px]:grid-cols-[22px_2.6em_minmax(0,1fr)] @max-[420px]:pl-[calc(var(--depth)*8px+2px)] max-[639px]:min-h-12';

const pickedFill =
  'bg-[color-mix(in_srgb,var(--color-acc)_16%,var(--color-surface))] shadow-[inset_3px_0_0_var(--color-acc)] hover:bg-[color-mix(in_srgb,var(--color-acc)_16%,var(--color-surface))]';

const endColumn =
  'flex items-center gap-2 pt-0.5 @max-[420px]:col-start-3 @max-[420px]:flex-wrap @max-[420px]:pt-0';

interface RowFrame {
  readonly node: PlanNode | CardNode | StepNode;
  readonly depth: number;
  readonly state: TreeState;
  readonly label: string;
  readonly toggleLabel: string;
  readonly className: string;
  readonly isOpen: boolean;
  readonly openable: boolean;
  readonly children: ReactElement;
}

const Frame = ({
  node,
  depth,
  state,
  label,
  toggleLabel,
  className,
  isOpen,
  openable,
  children,
}: RowFrame): ReactElement => {
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      state.onPick(node.key);
    }
  };
  return (
    <div
      ref={(row) => state.rowRef(node.key, row)}
      role="treeitem"
      tabIndex={0}
      aria-level={depth + 1}
      aria-label={label}
      aria-selected={state.selected === node.key}
      aria-current={state.selected === node.key ? 'true' : undefined}
      {...(openable ? { 'aria-expanded': isOpen } : {})}
      style={{ '--depth': depth } as CSSProperties}
      onClick={() => state.onPick(node.key)}
      onKeyDown={onKey}
      className={cx(rowBase, state.selected === node.key && pickedFill, className)}
    >
      <span className="grid place-items-center">
        {openable ? (
          <Toggle label={toggleLabel} open={isOpen} onToggle={() => state.onToggle(node.key)} />
        ) : null}
      </span>
      {children}
    </div>
  );
};

const PlanText = ({
  plan,
  chapter,
  context,
  lines,
  kids,
}: {
  readonly plan: BoardPlanView;
  readonly chapter: boolean;
  readonly context: boolean;
  readonly lines: number | undefined;
  readonly kids: number;
}): ReactElement => {
  const headline = headlineOf(plan);
  return (
    <span className="min-w-0">
      <span
        className={cx(
          'line-clamp-2 text-[clamp(13px,12.4px+.15vw,14.5px)] leading-[1.4]',
          chapter && 'text-[clamp(14px,13.2px+.2vw,16px)] leading-[1.35] font-semibold',
          context && 'text-faint',
          !headline.written && !context && 'text-dim',
        )}
      >
        {headline.text}
        {headline.written ? null : (
          <>
            {' '}
            <NoIntentTag />
          </>
        )}
      </span>
      <span className="mt-[3px] flex flex-wrap items-center gap-x-2 gap-y-0.5 text-small text-dim">
        <span className="font-mono text-micro whitespace-nowrap tabular-nums">plan #{plan.id}</span>
        <span>{levelWord(plan)}</span>
        {chapter ? (
          <span>
            {plural(kids, 'plan')}
            {lines === undefined ? '' : ` on ${plural(lines, 'line')}`}
          </span>
        ) : null}
        {plan.lineKey === null ? null : (
          <span className="rounded-chip bg-surface-3 px-[5px] py-0.5 font-mono text-micro leading-none text-fg">
            {plan.lineKey}
          </span>
        )}
        {plan.status === 'parked' ? (
          <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-micro leading-none text-dim">
            parked
          </span>
        ) : null}
      </span>
    </span>
  );
};

const PlanRow = ({
  node,
  depth,
  state,
  first,
}: {
  readonly node: PlanNode;
  readonly depth: number;
  readonly state: TreeState;
  readonly first: boolean;
}): ReactElement => {
  const { plan } = node;
  const { tree, view } = state;
  const headline = headlineOf(plan);
  const number = state.numbers.get(node.key);
  const chapter = plan.level === 'strategic' && depth === 0;
  const context = view?.context.has(node.key) === true;
  const progress = progressOf(cardsUnder(tree, node.key));
  const openable = openableChildren(tree, node, state.withCards).length > 0;
  const isOpen = state.open.has(node.key);
  return (
    <Frame
      node={node}
      depth={depth}
      state={state}
      label={`plan #${plan.id} ${headline.text}`}
      toggleLabel={`${isOpen ? 'Hide' : 'Show'} what is under plan #${plan.id}`}
      isOpen={isOpen}
      openable={openable}
      className={cx(
        chapter && !first && 'mt-3 rounded-none border-t border-line pt-3',
        chapter && first && 'pt-[7px]',
      )}
    >
      <>
        <span
          className={cx(
            'pt-[3px] font-mono text-small whitespace-nowrap tabular-nums',
            chapter && 'text-ui font-semibold',
            numberColour(state.selected === node.key, context, chapter),
          )}
        >
          {number ?? '–'}
        </span>
        <PlanText
          plan={plan}
          chapter={chapter}
          context={context}
          lines={state.lineCounts.get(node.key)}
          kids={node.children.filter((child) => tree.nodes.get(child)?.kind === 'plan').length}
        />
        <span className={endColumn}>
          {progress.waiting > 0 ? youTag(progress.waiting) : null}
          <StateMark state={plan.rollup.state} />
          {plan.rollup.cards > 0 ? fraction(plan.rollup.cardsDone, plan.rollup.cards) : null}
        </span>
      </>
    </Frame>
  );
};

const CardRow = ({
  node,
  depth,
  state,
}: {
  readonly node: CardNode;
  readonly depth: number;
  readonly state: TreeState;
}): ReactElement => {
  const { card } = node;
  const { tree } = state;
  const steps = node.children.flatMap((child) => {
    const step = tree.nodes.get(child);
    return step?.kind === 'step' ? [step] : [];
  });
  const isOpen = state.open.has(node.key);
  return (
    <Frame
      node={node}
      depth={depth}
      state={state}
      label={`card #${card.id} ${card.title}`}
      toggleLabel={`${isOpen ? 'Hide' : 'Show'} the steps of card #${card.id}`}
      isOpen={isOpen}
      openable={steps.length > 0}
      className=""
    >
      <>
        <span className="pt-[3px] font-mono text-small whitespace-nowrap text-faint tabular-nums">
          #{card.id}
        </span>
        <span
          className={cx(
            'line-clamp-2 min-w-0 text-ui leading-[1.4]',
            card.status === 'done' || card.status === 'backlog' || card.status === 'queued'
              ? 'text-dim'
              : 'text-fg',
          )}
        >
          {card.title}
        </span>
        <span className={endColumn}>
          {isWaiting(card) ? youTag(1) : null}
          {card.failedVerifications > 0 && card.status !== 'done' ? (
            <span
              title="Failed verification"
              className="font-mono text-[10.5px] leading-none font-medium text-crit"
            >
              {failedRoundsShort(card)}
            </span>
          ) : null}
          {isVerifying(card) ? (
            <span title="Being verified" className="inline-flex text-st-needs-review">
              <Spin />
            </span>
          ) : null}
          {steps.length > 0
            ? fraction(steps.filter((step) => step.state === 'done').length, steps.length)
            : null}
          <StateMark state={card.status === 'cancelled' ? 'cancelled' : cardState(card)} />
        </span>
      </>
    </Frame>
  );
};

const StepRow = ({
  node,
  depth,
  state,
}: {
  readonly node: StepNode;
  readonly depth: number;
  readonly state: TreeState;
}): ReactElement => (
  <Frame
    node={node}
    depth={depth}
    state={state}
    label={node.step.text}
    toggleLabel=""
    isOpen={false}
    openable={false}
    className=""
  >
    <>
      <span className="grid place-items-center pt-[3px]">
        <StepCheck state={node.state} />
      </span>
      <span
        className={cx(
          'min-w-0 text-label leading-[1.4]',
          node.state === 'done' ? 'text-faint' : 'text-dim',
          node.state === 'now' && 'text-fg',
        )}
      >
        {node.step.text}
      </span>
      <span className={endColumn}>{node.state === 'now' ? <NowTag>now</NowTag> : null}</span>
    </>
  </Frame>
);

const isShown = (key: NodeKey, state: TreeState): boolean => {
  const node = state.tree.nodes.get(key);
  if (node === undefined) {
    return false;
  }
  if (node.kind === 'plan') {
    return state.view === null || state.view.matches.has(key) || state.view.context.has(key);
  }
  if (!state.withCards) {
    return false;
  }
  const plan = chainOf(state.tree, key).find((above) => above.kind === 'plan');
  return state.view === null || (plan !== undefined && state.view.matches.has(plan.key));
};

const RowOf = ({
  node,
  depth,
  state,
  first,
}: {
  readonly node: PlanNode | CardNode | StepNode;
  readonly depth: number;
  readonly state: TreeState;
  readonly first: boolean;
}): ReactElement => {
  if (node.kind === 'plan') {
    return <PlanRow node={node} depth={depth} state={state} first={first} />;
  }
  return node.kind === 'card' ? (
    <CardRow node={node} depth={depth} state={state} />
  ) : (
    <StepRow node={node} depth={depth} state={state} />
  );
};

const Branch = ({
  k,
  depth,
  state,
  first,
}: {
  readonly k: NodeKey;
  readonly depth: number;
  readonly state: TreeState;
  readonly first: boolean;
}): ReactElement | null => {
  const node = state.tree.nodes.get(k);
  if (node === undefined || !isShown(k, state)) {
    return null;
  }
  return (
    <Fragment>
      <RowOf node={node} depth={depth} state={state} first={first} />
      {state.open.has(k)
        ? openableChildren(state.tree, node, state.withCards).map((child) => (
            <Branch key={child} k={child} depth={depth + 1} state={state} first={false} />
          ))
        : null}
    </Fragment>
  );
};

export const PlanTree = ({
  state,
  note,
}: {
  readonly state: TreeState;
  readonly note: string | null;
}): ReactElement => {
  const { chapters, unlinked } = outlineOf(state.tree);
  const shownUnlinked = unlinked.filter((key) => isShown(key, state));
  return (
    <div role="tree" aria-label="Plans">
      {note === null ? null : <p className="m-0 px-2 pt-1 pb-2 text-small text-dim">{note}</p>}
      {chapters.map((key, at) => (
        <Branch key={key} k={key} depth={0} state={state} first={at === 0 && note === null} />
      ))}
      {shownUnlinked.length === 0 ? null : (
        <div
          role="group"
          aria-label="Not linked to a strategic plan"
          className={cx(chapters.length > 0 && 'mt-4 border-t border-line-solid')}
        >
          <div className="px-2 pt-3 pb-1">
            <b className="text-ui font-semibold">
              Not linked to a strategic plan{' '}
              <span className="ml-1.5 font-mono font-medium text-dim">{shownUnlinked.length}</span>
            </b>
            <p className="mt-1 mb-0 max-w-[60ch] text-small leading-[1.45] text-dim">
              Made without a parent plan, so they can&apos;t nest yet. They stay listed here so none
              are hidden.
            </p>
          </div>
          {shownUnlinked.map((key) => (
            <Branch key={key} k={key} depth={0} state={state} first={false} />
          ))}
        </div>
      )}
    </div>
  );
};
