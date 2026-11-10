import type { ReactElement, ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { useBoard } from '../board/api/queries';
import { useBoardSocket } from '../board/api/useBoardSocket';
import { emptyBoard } from '../board/logic/state';
import type { Project } from '../library/api/types';
import { Glyph, LiveDot } from './components/Atoms';
import { CardPane, StepPane } from './components/ItemPanes';
import { PlanPane } from './components/PlanPane';
import type { TreeState } from './components/PlanTree';
import { PlanTree } from './components/PlanTree';
import type { NodeKey, PlanTree as Tree } from './logic/tree';
import {
  cardKey,
  cardsUnder,
  chainOf,
  crumbsOf,
  defaultOpen,
  firstSelection,
  keyOf,
  liveCount,
  liveKeys,
  passedOf,
  shownTree,
  waitingCards,
} from './logic/tree';
import { usePhoneWidth } from './usePhoneWidth';

/*
 * A project's Plan section (docs/mockups/plan-page-focus.html): the plan tree on the left, the
 * picked item on the right, and the trail from the item up to its top plan above both. The tree is
 * the project's board (GET /board?project=<id>), kept live by the board's socket and read again
 * after a reconnect; the screen only reads. The picked item lives in the address (?item=card-41),
 * so a link or a reload opens it; ?item=none is a cleared trail. Cancelled plans, with their cards,
 * stay out of the tree until Show cancelled is pressed; a plan under a cancelled parent becomes a
 * top plan meanwhile.
 */

/** How a pick arrived: from the tree's own rows, or from anywhere else (which also scrolls). */
type How = 'tap' | 'go';

const toolButton =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-control border-0 bg-surface px-2.5 py-[7px] text-label leading-none font-medium whitespace-nowrap text-dim shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-hover hover:text-fg max-[720px]:min-h-10';

const Toolbar = ({
  tree,
  liveOnly,
  live,
  cancelled,
  showCancelled,
  onLiveOnly,
  onShowCancelled,
  onGo,
  onAll,
}: {
  readonly tree: Tree;
  readonly liveOnly: boolean;
  readonly live: number;
  /** How many of the project's plans are cancelled. */
  readonly cancelled: number;
  readonly showCancelled: boolean;
  readonly onLiveOnly: (on: boolean) => void;
  readonly onShowCancelled: (on: boolean) => void;
  readonly onGo: (key: NodeKey) => void;
  readonly onAll: (open: boolean) => void;
}): ReactElement => {
  const waiting = waitingCards(tree);
  const [first] = waiting;
  const cards = tree.roots.flatMap((root) => cardsUnder(tree, root));
  const plans = [...tree.nodes.values()].filter((node) => node.kind === 'plan').length;
  const seg = (on: boolean): string =>
    cx(
      'inline-flex cursor-pointer items-center gap-1.5 rounded-chip border-0 px-[11px] py-[7px] text-label leading-none font-medium whitespace-nowrap max-[720px]:min-h-10',
      on ? 'bg-surface-3 text-fg' : 'bg-transparent text-dim',
    );
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-2">
      <div
        role="group"
        aria-label="Show"
        className="inline-flex rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)]"
      >
        <button
          type="button"
          aria-pressed={!liveOnly}
          className={seg(!liveOnly)}
          onClick={() => onLiveOnly(false)}
        >
          Everything
        </button>
        <button
          type="button"
          aria-pressed={liveOnly}
          className={seg(liveOnly)}
          onClick={() => onLiveOnly(true)}
        >
          <LiveDot />
          Live now <em className="font-mono text-micro leading-none text-acc not-italic">{live}</em>
        </button>
      </div>
      {first === undefined ? null : (
        <button
          type="button"
          onClick={() => onGo(cardKey(first.id))}
          className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-control border-0 bg-warn-soft px-[11px] py-[7px] text-label leading-[1.2] shadow-[inset_0_0_0_1px_var(--color-warn-hair)] max-[720px]:min-h-10 max-[720px]:flex-[1_1_100%]"
        >
          <Glyph name="me" size={14} className="text-warn" />
          <b className="font-semibold whitespace-nowrap text-warn">{waiting.length} needs you</b>
          <span className="overflow-hidden text-ellipsis whitespace-nowrap text-fg">
            {first.title}, card #{first.id}
          </span>
        </button>
      )}
      <span className="flex-1 max-[720px]:hidden" />
      <span className="text-label whitespace-nowrap text-dim max-[720px]:hidden">
        <b className="font-mono font-semibold text-fg">{plans}</b> plans ·{' '}
        <b className="font-mono font-semibold text-fg">{cards.length}</b> cards ·{' '}
        <b className="font-mono font-semibold text-fg">
          {cards.filter((card) => card.status === 'done').length}
        </b>{' '}
        done
      </span>
      <span className="flex gap-2 max-[720px]:ml-auto">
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

const Trail = ({
  tree,
  selected,
  onGo,
  onClear,
}: {
  readonly tree: Tree;
  readonly selected: NodeKey | null;
  readonly onGo: (key: NodeKey) => void;
  readonly onClear: () => void;
}): ReactElement => {
  const chain = crumbsOf(tree, selected);
  return (
    <div
      aria-live="polite"
      className="sticky top-0 z-30 mb-3 flex flex-none items-start gap-2.5 rounded-control bg-[color-mix(in_srgb,var(--color-surface)_94%,transparent)] py-2 pr-2.5 pl-3 shadow-[inset_0_0_0_1px_var(--color-line),0_8px_18px_-12px_var(--color-scrim)] backdrop-blur-[8px] max-[720px]:flex-wrap max-[720px]:gap-x-2.5 max-[720px]:gap-y-1.5 max-[720px]:px-2.5"
    >
      <span className="flex-none pt-2 font-mono text-[10.5px] leading-none font-medium tracking-[0.12em] text-acc uppercase max-[720px]:pt-0">
        Trail
      </span>
      <nav
        aria-label="Trail"
        className="flex min-w-0 flex-1 flex-wrap items-center gap-1 max-[720px]:order-3 max-[720px]:flex-[1_1_100%]"
      >
        {chain.length === 0 ? (
          <span className="py-[5px] text-label text-dim">
            Pick any step, card or plan to see how it links up to the big plan.
          </span>
        ) : (
          chain.map((crumb, at) => (
            <span key={crumb.id} className="contents">
              {at === 0 ? null : (
                <span aria-hidden="true" className="inline-flex text-faint">
                  <Glyph name="sep" size={12} />
                </span>
              )}
              <button
                type="button"
                onClick={() => onGo(crumb.key)}
                aria-current={at === 0 ? 'true' : undefined}
                className={cx(
                  'cursor-pointer rounded-chip border-0 px-2 py-[5px] text-left text-label leading-[1.3] font-medium max-[720px]:px-[9px] max-[720px]:py-[7px]',
                  at === 0
                    ? 'bg-acc-soft text-acc hover:bg-[rgb(79_209_255/0.2)]'
                    : 'bg-surface-2 text-fg hover:bg-hover',
                )}
              >
                {crumb.text}
              </button>
            </span>
          ))
        )}
      </nav>
      {chain.length === 0 ? null : (
        <button
          type="button"
          onClick={onClear}
          className="flex-none cursor-pointer border-0 bg-transparent px-1 py-1.5 text-small text-faint hover:text-fg max-[720px]:order-2 max-[720px]:ml-auto max-[720px]:py-0"
        >
          Clear
        </button>
      )}
    </div>
  );
};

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
  const [params, setParams] = useSearchParams();
  const word = params.get('item');
  const addressed = keyOf(word);
  let selected: NodeKey | null = null;
  if (addressed !== null && tree.nodes.has(addressed)) {
    selected = addressed;
  } else if (word !== 'none') {
    selected = firstSelection(tree);
  }
  const [open, setOpen] = useState<Set<NodeKey> | null>(null);
  const shown = open ?? defaultOpen(tree, selected);
  const [liveOnly, setLiveOnly] = useState(false);
  const phone = usePhoneWidth();
  const [sheet, setSheet] = useState(false);
  const rows = useRef(new Map<NodeKey, HTMLElement>());
  const pane = useRef<HTMLElement>(null);
  // a pick from anywhere but the tree's own rows brings its row into view; the number counts them
  const [centre, setCentre] = useState<{ key: NodeKey | null; smooth: boolean; n: number }>({
    key: null,
    smooth: false,
    n: 0,
  });

  const pick = useCallback(
    (key: NodeKey, how: How): void => {
      setOpen((held) => {
        const next = new Set(held ?? defaultOpen(tree, selected));
        for (const above of chainOf(tree, key).slice(1)) {
          next.add(above.key);
        }
        return next;
      });
      setParams(
        (held) => {
          const next = new URLSearchParams(held);
          next.set('item', key);
          return next;
        },
        { replace: true },
      );
      if (how === 'go') {
        setCentre((held) => ({ key, smooth: true, n: held.n + 1 }));
      }
      if (phone) {
        setSheet(true);
      }
    },
    [tree, selected, setParams, phone],
  );

  // the first time the tree holds the picked item, its row is brought into view in the tree's own
  // box; on a phone the tree is the page, which opens at its top
  const placed = useRef(false);
  useEffect(() => {
    if (!placed.current && selected !== null && tree.nodes.has(selected)) {
      placed.current = true;
      if (!phone) {
        setCentre((held) => ({ key: selected, smooth: false, n: held.n + 1 }));
      }
    }
  }, [selected, tree, phone]);

  useEffect(() => {
    if (centre.key === null) {
      return;
    }
    rows.current.get(centre.key)?.scrollIntoView({
      block: 'center',
      behavior: centre.smooth ? 'smooth' : 'auto',
    });
  }, [centre]);

  // a new pick opens the pane at its top
  useEffect(() => {
    pane.current?.scrollTo({ top: 0 });
  }, [selected]);

  const chain = chainOf(tree, selected);
  const only = useMemo(() => (liveOnly ? liveKeys(tree) : null), [liveOnly, tree]);
  const state: TreeState = {
    tree,
    open: shown,
    selected,
    chain: new Set(chain.map((node) => node.key)),
    pass: passedOf(tree, chain),
    only,
    onToggle: (key) =>
      setOpen(() => {
        const next = new Set(shown);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      }),
    onPick: (key) => pick(key, 'tap'),
    rowRef: (key, row) => {
      if (row === null) {
        rows.current.delete(key);
      } else {
        rows.current.set(key, row);
      }
    },
  };

  if (board.data === undefined) {
    return (
      <Centre>
        {board.isError ? (
          <InlineNotice tone="warn">
            The plans could not be read: {describeFailure(board.error).message}
          </InlineNotice>
        ) : (
          <Spinner size={14} label="Reading the plans" />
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

  const go = (key: NodeKey): void => pick(key, 'go');
  const node = selected === null ? undefined : tree.nodes.get(selected);
  let detail: ReactNode = (
    <p className="m-0 p-[18px] text-ui text-dim">Pick a plan, card or step in the tree.</p>
  );
  if (node?.kind === 'plan') {
    detail = <PlanPane key={node.key} tree={tree} node={node} onGo={go} scroller={pane} />;
  } else if (node?.kind === 'card') {
    detail = <CardPane tree={tree} node={node} onGo={go} />;
  } else if (node?.kind === 'step') {
    detail = <StepPane tree={tree} node={node} onGo={go} />;
  }

  return (
    <div
      aria-label="Plan"
      role="region"
      className="flex min-h-0 flex-1 flex-col px-4 pt-3.5 pb-3 max-[720px]:block max-[720px]:pt-3 max-[720px]:pb-12"
    >
      <Toolbar
        tree={tree}
        liveOnly={liveOnly}
        live={liveCount(tree)}
        cancelled={cancelled}
        showCancelled={showCancelled}
        onShowCancelled={setShowCancelled}
        onLiveOnly={(on) => {
          setLiveOnly(on);
          if (on) {
            const keep = liveKeys(tree);
            setOpen(new Set([...shown, ...keep]));
          }
        }}
        onGo={go}
        onAll={(on) =>
          setOpen(
            on
              ? new Set(
                  [...tree.nodes.values()]
                    .filter((one) => one.children.length > 0)
                    .map((one) => one.key),
                )
              : new Set(tree.roots),
          )
        }
      />
      <Trail
        tree={tree}
        selected={selected}
        onGo={go}
        onClear={() =>
          setParams(
            (held) => {
              const next = new URLSearchParams(held);
              next.set('item', 'none');
              return next;
            },
            { replace: true },
          )
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(330px,420px)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] items-start gap-3 max-[720px]:block">
        <div className="max-h-full min-w-0 [scrollbar-color:var(--color-surface-3)_transparent] overflow-auto overscroll-contain rounded-control bg-surface px-1.5 pt-1.5 pb-2.5 shadow-[inset_0_0_0_1px_var(--color-line)] max-[720px]:max-h-none max-[720px]:overflow-visible max-[720px]:px-1 max-[720px]:pt-1">
          <PlanTree state={state} />
        </div>
        <aside
          ref={pane}
          aria-label="The picked item"
          className={cx(
            'max-h-full [scrollbar-color:var(--color-surface-3)_transparent] overflow-auto rounded-control bg-surface shadow-[inset_0_0_0_1px_var(--color-line)]',
            'max-[720px]:fixed max-[720px]:inset-0 max-[720px]:z-[60] max-[720px]:max-h-none max-[720px]:rounded-none max-[720px]:shadow-none max-[720px]:transition-transform max-[720px]:duration-[220ms]',
            !sheet && 'max-[720px]:invisible max-[720px]:translate-x-full',
          )}
        >
          <button
            type="button"
            onClick={() => {
              setSheet(false);
              setCentre((held) => ({ key: selected, smooth: false, n: held.n + 1 }));
            }}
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
