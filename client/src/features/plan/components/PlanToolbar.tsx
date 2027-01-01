import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { PlanFilter } from '../logic/filter';
import { filterOrder, rollupWords } from '../logic/filter';
import type { NodeKey, PlanTree } from '../logic/tree';
import { cardKey, cardsUnder, waitingCards } from '../logic/tree';
import { Glyph, StateGlyph } from './Atoms';

const toolButton =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-control border-0 bg-surface px-2.5 py-[7px] text-label leading-none font-medium whitespace-nowrap text-dim shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc max-[639px]:min-h-11';

const filterWords: Readonly<Record<PlanFilter, string>> = {
  all: 'All',
  doing: rollupWords.doing,
  notStarted: rollupWords.notStarted,
  done: rollupWords.done,
};

export const PlanToolbar = ({
  tree,
  filter,
  counts,
  cancelled,
  showCancelled,
  withCards,
  onFilter,
  onShowCancelled,
  onWithCards,
  onGo,
  onAll,
}: {
  readonly tree: PlanTree;
  readonly filter: PlanFilter;
  readonly counts: Readonly<Record<PlanFilter, number>>;
  readonly cancelled: number;
  readonly showCancelled: boolean;
  readonly withCards: boolean;
  readonly onFilter: (filter: PlanFilter) => void;
  readonly onShowCancelled: (on: boolean) => void;
  readonly onWithCards: (on: boolean) => void;
  readonly onGo: (key: NodeKey) => void;
  readonly onAll: (open: boolean) => void;
}): ReactElement => {
  const waiting = waitingCards(tree);
  const [first] = waiting;
  const cards = tree.roots.flatMap((root) => cardsUnder(tree, root));
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div
        role="group"
        aria-label="Show plans"
        className="inline-flex max-w-full overflow-x-auto rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)]"
      >
        {filterOrder.map((one) => {
          const on = filter === one;
          return (
            <button
              key={one}
              type="button"
              aria-pressed={on}
              onClick={() => onFilter(one)}
              className={cx(
                'inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-chip border-0 px-[11px] py-[7px] text-label leading-none font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc max-[639px]:min-h-11',
                on
                  ? 'bg-surface-3 text-fg shadow-[inset_0_-2px_0_var(--color-acc)]'
                  : 'bg-transparent text-dim hover:text-fg',
              )}
            >
              {one === 'all' ? null : <StateGlyph state={one} />}
              {filterWords[one]}
              <em
                className={cx(
                  'font-mono text-micro leading-none not-italic',
                  on ? 'text-acc' : 'text-faint',
                )}
              >
                {counts[one]}
              </em>
            </button>
          );
        })}
      </div>
      {first === undefined ? null : (
        <button
          type="button"
          onClick={() => onGo(cardKey(first.id))}
          className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-control border-0 bg-warn-soft px-[11px] py-[7px] text-label leading-[1.2] shadow-[inset_0_0_0_1px_var(--color-warn-hair)] max-[639px]:min-h-11 max-[639px]:flex-[1_1_100%]"
        >
          <Glyph name="me" size={14} className="text-warn" />
          <b className="font-semibold whitespace-nowrap text-warn">{waiting.length} needs you</b>
          <span className="overflow-hidden text-ellipsis whitespace-nowrap text-fg">
            {first.title}, card #{first.id}
          </span>
        </button>
      )}
      <span className="flex-1 max-[639px]:hidden" />
      <span className="text-label whitespace-nowrap text-dim max-[639px]:hidden">
        <b className="font-mono font-semibold text-fg">{counts.all}</b> plans ·{' '}
        <b className="font-mono font-semibold text-fg">{cards.length}</b> cards ·{' '}
        <b className="font-mono font-semibold text-fg">
          {cards.filter((card) => card.status === 'done').length}
        </b>{' '}
        done
      </span>
      <span className="flex flex-wrap gap-2 max-[639px]:w-full">
        {cancelled === 0 ? null : (
          <button
            type="button"
            aria-pressed={showCancelled}
            className={toolButton}
            onClick={() => onShowCancelled(!showCancelled)}
          >
            Show cancelled ({cancelled})
          </button>
        )}
        <button
          type="button"
          aria-pressed={withCards}
          className={cx(toolButton, withCards && 'bg-surface-3 text-fg')}
          onClick={() => onWithCards(!withCards)}
        >
          Show cards in the tree
        </button>
        <button type="button" className={toolButton} onClick={() => onAll(true)}>
          <Glyph name="open" size={14} />
          Expand all
        </button>
        <button type="button" className={toolButton} onClick={() => onAll(false)}>
          <Glyph name="shut" size={14} />
          Collapse all
        </button>
      </span>
    </div>
  );
};
