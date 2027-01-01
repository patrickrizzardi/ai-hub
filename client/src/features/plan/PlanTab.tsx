import type { ReactElement, ReactNode } from 'react';
import { useMemo, useState } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import { plural } from '@/lib/words';

import { useBoard } from '../board/api/queries';
import { useBoardSocket } from '../board/api/useBoardSocket';
import { emptyBoard } from '../board/logic/state';
import type { Project } from '../library/api/types';
import { useLineCounts } from './api/queries';
import { Glyph } from './components/Atoms';
import { CardPane, StepPane } from './components/ItemPanes';
import { PlanPane } from './components/PlanPane';
import { FilterEmpty, LoadingPlans, ReadFailure } from './components/PlanStates';
import { PlanToolbar } from './components/PlanToolbar';
import type { TreeState } from './components/PlanTree';
import { PlanTree } from './components/PlanTree';
import type { PlanFilter } from './logic/filter';
import { filterCounts, rollupWords, viewOf } from './logic/filter';
import { numbersOf, openableChildren } from './logic/outline';
import { shownTree } from './logic/tree';
import { usePlanNavigation } from './usePlanNavigation';

const Centre = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid flex-1 place-items-center p-6">{children}</div>
);

export const PlanTab = ({ project }: { readonly project: Project }): ReactElement => {
  useBoardSocket();
  const board = useBoard({ kind: 'project', projectId: project.id });
  const [showCancelled, setShowCancelled] = useState(false);
  const { tree, cancelled } = useMemo(
    () => shownTree(board.data ?? emptyBoard, showCancelled),
    [board.data, showCancelled],
  );
  const nav = usePlanNavigation(tree);
  const { selected, open, setOpen, go } = nav;
  const [filter, setFilter] = useState<PlanFilter>('all');
  const counts = useMemo(() => filterCounts(tree), [tree]);
  const view = useMemo(() => viewOf(tree, filter), [tree, filter]);
  const numbers = useMemo(() => numbersOf(tree), [tree]);
  const lineCounts = useLineCounts(tree);

  const chooseFilter = (next: PlanFilter): void => {
    setFilter(next);
    const shown = viewOf(tree, next);
    if (shown !== null) {
      setOpen((held) => new Set([...held, ...shown.context]));
    }
  };

  const state: TreeState = {
    tree,
    open,
    selected,
    withCards: nav.withCards,
    view,
    numbers,
    lineCounts,
    onToggle: (key) =>
      setOpen((held) => {
        const next = new Set(held);
        if (!next.delete(key)) {
          next.add(key);
        }
        return next;
      }),
    onPick: nav.tap,
    rowRef: nav.rowRef,
  };

  if (board.data === undefined) {
    return (
      <Centre>
        {board.isError ? (
          <ReadFailure
            reason={describeFailure(board.error).message}
            onRetry={() => void board.refetch()}
          />
        ) : (
          <LoadingPlans />
        )}
      </Centre>
    );
  }
  if (tree.roots.length === 0 && cancelled === 0) {
    return (
      <Centre>
        <EmptyState
          title="No plans in this project yet"
          description="When a lead plans work for this project, the plan, its cards and their steps show here."
        />
      </Centre>
    );
  }

  const node = selected === null ? undefined : tree.nodes.get(selected);
  let detail: ReactNode = (
    <p className="m-0 p-[18px] text-ui text-dim">Pick a plan, card or step in the tree.</p>
  );
  if (node?.kind === 'plan') {
    detail = <PlanPane key={node.key} tree={tree} node={node} onGo={go} scroller={nav.pane} />;
  } else if (node?.kind === 'card') {
    detail = <CardPane tree={tree} node={node} onGo={go} />;
  } else if (node?.kind === 'step') {
    detail = <StepPane tree={tree} node={node} onGo={go} />;
  }
  const emptyFilter = filter !== 'all' && counts[filter] === 0;
  const note =
    view === null || emptyFilter
      ? null
      : `Showing ${plural(counts[filter as Exclude<PlanFilter, 'all'>], 'plan')} that ${counts[filter as Exclude<PlanFilter, 'all'>] === 1 ? 'is' : 'are'} ${rollupWords[filter as Exclude<PlanFilter, 'all'>].toLowerCase()}.${view.context.size === 0 ? '' : ' Plans above them show faint, so you can see what they belong to.'}`;

  return (
    <div
      aria-label="Plan"
      role="region"
      className="flex min-h-0 flex-1 flex-col px-4 pt-3 pb-3 max-[1023px]:block max-[720px]:pb-12 max-[639px]:px-3"
    >
      <PlanToolbar
        tree={tree}
        filter={filter}
        counts={counts}
        cancelled={cancelled}
        showCancelled={showCancelled}
        withCards={nav.withCards}
        onFilter={chooseFilter}
        onShowCancelled={setShowCancelled}
        onWithCards={nav.setWithCards}
        onGo={go}
        onAll={(on) =>
          setOpen(
            on
              ? new Set(
                  [...tree.nodes.values()]
                    .filter((one) => openableChildren(tree, one, nav.withCards).length > 0)
                    .map((one) => one.key),
                )
              : new Set(),
          )
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-1 items-start gap-3 min-[1024px]:grid-cols-[minmax(380px,0.85fr)_minmax(0,1.3fr)] min-[1024px]:grid-rows-[minmax(0,1fr)] min-[1920px]:grid-cols-[minmax(480px,0.8fr)_minmax(0,1.2fr)]">
        <div className="@container max-h-full min-w-0 [scrollbar-color:var(--color-surface-3)_transparent] overflow-auto overscroll-contain rounded-control bg-surface px-2 pt-2 pb-3 shadow-[inset_0_0_0_1px_var(--color-line)] max-[1023px]:max-h-none max-[1023px]:overflow-visible">
          {emptyFilter ? (
            <FilterEmpty filter={filter} counts={counts} onShowAll={() => setFilter('all')} />
          ) : (
            <PlanTree state={state} note={note} />
          )}
        </div>
        <aside
          ref={nav.pane}
          aria-label="The picked item"
          className={cx(
            '@container max-h-full [scrollbar-color:var(--color-surface-3)_transparent] overflow-auto rounded-control bg-surface shadow-[inset_0_0_0_1px_var(--color-line)] max-[1023px]:max-h-none',
            'max-[720px]:fixed max-[720px]:inset-0 max-[720px]:z-[60] max-[720px]:max-h-none max-[720px]:rounded-none max-[720px]:shadow-none max-[720px]:transition-transform max-[720px]:duration-[220ms]',
            !nav.sheet && 'max-[720px]:invisible max-[720px]:translate-x-full',
          )}
        >
          <button
            type="button"
            onClick={nav.closeSheet}
            className="sticky top-0 z-[4] hidden min-h-12 w-full cursor-pointer items-center gap-2 border-0 border-b border-line-solid bg-surface px-4 text-left text-row leading-none font-medium text-acc max-[720px]:flex"
          >
            <Glyph name="back" size={16} />
            Back to the plan
          </button>
          {detail}
        </aside>
      </div>
    </div>
  );
};
