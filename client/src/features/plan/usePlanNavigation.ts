import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { firstSelection } from './logic/outline';
import type { NodeKey, PlanTree } from './logic/tree';
import { chainOf, keyOf } from './logic/tree';
import { usePhoneWidth } from './usePhoneWidth';

interface Centre {
  readonly key: NodeKey | null;
  readonly smooth: boolean;
  readonly count: number;
}

export interface PlanNavigation {
  readonly selected: NodeKey | null;
  readonly open: ReadonlySet<NodeKey>;
  readonly setOpen: Dispatch<SetStateAction<ReadonlySet<NodeKey>>>;
  readonly withCards: boolean;
  readonly setWithCards: (on: boolean) => void;
  readonly sheet: boolean;
  readonly closeSheet: () => void;
  readonly pane: RefObject<HTMLElement | null>;
  readonly rowRef: (key: NodeKey, row: HTMLElement | null) => void;
  readonly tap: (key: NodeKey) => void;
  readonly go: (key: NodeKey) => void;
}

export const usePlanNavigation = (tree: PlanTree): PlanNavigation => {
  const [params, setParams] = useSearchParams();
  const addressed = keyOf(params.get('item'));
  const selected: NodeKey | null =
    addressed !== null && tree.nodes.has(addressed) ? addressed : firstSelection(tree);
  const [open, setOpen] = useState<ReadonlySet<NodeKey>>(new Set());
  const [withCards, setWithCards] = useState(false);
  const phone = usePhoneWidth();
  const [sheet, setSheet] = useState(false);
  const rows = useRef(new Map<NodeKey, HTMLElement>());
  const pane = useRef<HTMLElement>(null);
  const [centre, setCentre] = useState<Centre>({ key: null, smooth: false, count: 0 });

  const reveal = useCallback(
    (key: NodeKey): void => {
      const above = chainOf(tree, key)
        .slice(1)
        .map((node) => node.key);
      setOpen((held) =>
        above.every((one) => held.has(one)) ? held : new Set([...held, ...above]),
      );
      if (!key.startsWith('plan-')) {
        setWithCards(true);
      }
    },
    [tree],
  );

  const pick = useCallback(
    (key: NodeKey, smooth: boolean): void => {
      reveal(key);
      setParams(
        (held) => {
          const next = new URLSearchParams(held);
          next.set('item', key);
          return next;
        },
        { replace: true },
      );
      if (smooth) {
        setCentre((held) => ({ key, smooth: true, count: held.count + 1 }));
      }
      if (phone) {
        setSheet(true);
      }
    },
    [reveal, setParams, phone],
  );

  const revealed = useRef<NodeKey | null>(null);
  useEffect(() => {
    if (selected === null || revealed.current === selected || !tree.nodes.has(selected)) {
      return;
    }
    const first = revealed.current === null;
    revealed.current = selected;
    reveal(selected);
    if (first && !phone) {
      setCentre((held) => ({ key: selected, smooth: false, count: held.count + 1 }));
    }
  }, [selected, tree, reveal, phone]);

  useEffect(() => {
    if (centre.key !== null) {
      rows.current.get(centre.key)?.scrollIntoView({
        block: 'center',
        behavior: centre.smooth ? 'smooth' : 'auto',
      });
    }
  }, [centre]);

  useEffect(() => {
    pane.current?.scrollTo({ top: 0 });
  }, [selected]);

  return {
    selected,
    open,
    setOpen,
    withCards,
    setWithCards,
    sheet,
    closeSheet: () => {
      setSheet(false);
      setCentre((held) => ({ key: selected, smooth: false, count: held.count + 1 }));
    },
    pane,
    rowRef: (key, row) => {
      if (row === null) {
        rows.current.delete(key);
      } else {
        rows.current.set(key, row);
      }
    },
    tap: (key) => pick(key, false),
    go: (key) => pick(key, true),
  };
};
