import type { ReactElement } from 'react';
import { memo, useEffect, useMemo, useRef } from 'react';

import { cx } from '@/lib/cx';

import type { ContentsPoint, PointKind } from './points';
import type { ContentsModel } from './useContentsModel';
import { useCurrentPoint } from './useCurrentPoint';
import { useListWindow } from './useListWindow';

/** One line of the outline: 12px text with 4px above and below. */
const lineHeight = 24;

const indent: Record<PointKind, string> = {
  you: 'pl-2.5 before:mr-1.5 before:inline-block before:size-[5px] before:rounded-round before:bg-acc/60 before:align-[1px]',
  h1: 'pl-5',
  h2: 'pl-[30px]',
};

const Entry = memo(function Entry({
  point,
  current,
  onJump,
}: {
  readonly point: ContentsPoint;
  readonly current: boolean;
  readonly onJump: (point: ContentsPoint) => void;
}): ReactElement {
  return (
    <li className="h-6">
      <button
        type="button"
        {...(current ? { 'aria-current': 'location' as const } : {})}
        onClick={() => onJump(point)}
        className={cx(
          'block h-6 w-full cursor-pointer truncate rounded-r-chip border-0 bg-transparent py-1 pr-2.5 text-left text-small leading-[1.3] transition-colors duration-[120ms] ease-out motion-reduce:transition-none',
          'hover:bg-hover hover:text-fg focus-visible:text-fg focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-acc',
          indent[point.kind],
          current
            ? 'border-l-2 border-acc text-fg'
            : 'border-l border-line text-placeholder group-hover/outline:text-dim',
        )}
      >
        {point.text}
      </button>
    </li>
  );
});

/**
 * The session's table of contents on a wide screen: a quiet outline in the empty space right of the
 * chat column. It scrolls on its own, shows the entry the reader is at, and a click jumps the chat
 * there. Small and fill-less at rest, clearer under the pointer; it is hidden until the chat area is
 * wide enough that the column leaves it room (the page's `pane` container, 1,268 px).
 */
export const ContentsOutline = ({ model }: { readonly model: ContentsModel }): ReactElement => {
  const list = useRef<HTMLOListElement>(null);
  const sizes = useMemo(() => model.points.map(() => lineHeight), [model.points]);
  const { range, before, after, onScroll, scrollToIndex } = useListWindow(sizes, list);
  const here = useCurrentPoint(model);
  const hereIndex = here?.index ?? -1;

  // the outline follows the reader: the current entry is brought into view when it changes
  useEffect(() => {
    if (hereIndex >= 0) {
      scrollToIndex(hereIndex, 'nearest');
    }
    // only a change of place moves the outline; the list's own identity changes with every live delta
  }, [hereIndex]);

  return (
    <nav
      aria-label="Session contents"
      // the column is 820px and centred; the outline starts 24px right of it and stops short of the
      // chat's scrollbar
      className="group/outline absolute top-4 bottom-4 left-[calc(50%+434px)] hidden w-[min(280px,calc(50%-450px))] flex-col @min-[1268px]/pane:flex"
    >
      <p
        aria-hidden="true"
        className="m-0 mb-1.5 ml-2.5 text-[10.5px] leading-none font-semibold tracking-[0.08em] text-placeholder transition-colors duration-[120ms] ease-out group-hover/outline:text-dim motion-reduce:transition-none"
      >
        TOC
      </p>
      <ol
        ref={list}
        onScroll={onScroll}
        className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
      >
        <li aria-hidden="true" role="presentation" style={{ height: before }} />
        {model.points.slice(range.start, range.end).map((point) => (
          <Entry
            key={point.key}
            point={point}
            current={point.key === here?.point.key}
            onJump={model.jump}
          />
        ))}
        <li aria-hidden="true" role="presentation" style={{ height: after }} />
      </ol>
    </nav>
  );
};
