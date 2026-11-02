import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import { chainOf } from '../logic/model';

interface Edge {
  readonly key: string;
  readonly path: string;
  readonly satisfied: boolean;
  readonly taskId: number;
  readonly dependsOn: number;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly y: number;
}

const curve = (from: Box, to: Box): string => {
  if (from.right <= to.left) {
    const k = Math.max(24, (to.left - from.right) / 2);
    return `M${from.right} ${from.y} C${from.right + k} ${from.y} ${to.left - k} ${to.y} ${to.left - 2} ${to.y}`;
  }
  if (to.right <= from.left) {
    const k = Math.max(24, (from.left - to.right) / 2);
    return `M${from.left} ${from.y} C${from.left - k} ${from.y} ${to.right + k} ${to.y} ${to.right + 2} ${to.y}`;
  }
  return `M${from.right} ${from.y} C${from.right + 34} ${from.y} ${to.right + 34} ${to.y} ${to.right + 2} ${to.y}`;
};

/** Measures where every card sits inside `box` and draws one curve per "waits on" edge between two of them. */
const measure = (box: HTMLElement, tasks: ReadonlyArray<TaskView>): Array<Edge> => {
  const origin = box.getBoundingClientRect();
  const find = (id: number): Box | null => {
    const element = box.querySelector(`[data-card="${id}"]`);
    if (element === null) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left - origin.left + box.scrollLeft,
      right: rect.right - origin.left + box.scrollLeft,
      y: rect.top - origin.top + box.scrollTop + 16,
    };
  };
  const done = new Set(tasks.filter((task) => task.status === 'done').map((task) => task.id));
  return tasks.flatMap((task) =>
    task.dependsOn.flatMap((dependsOn) => {
      // from the card that waits to the card it waits on: the arrowhead lands on the blocker
      const from = find(task.id);
      const to = find(dependsOn);
      return from === null || to === null
        ? []
        : [
            {
              key: `${dependsOn}-${task.id}`,
              path: curve(from, to),
              satisfied: done.has(dependsOn),
              taskId: task.id,
              dependsOn,
            },
          ];
    }),
  );
};

/**
 * The lines that link a card to the cards it waits on, the arrowhead on the card waited on: amber and solid while one is open, green
 * and dashed once it is done. With a card open, the lines of its chain stand out and the rest
 * fade; "Selected card" draws only its chain. It is laid over the columns and ignores the pointer.
 */
export const LinkOverlay = ({
  tasks,
  selectedId,
  mode,
}: {
  readonly tasks: ReadonlyArray<TaskView>;
  readonly selectedId: number | null;
  readonly mode: 'all' | 'sel';
}): ReactElement | null => {
  const anchor = useRef<SVGSVGElement>(null);
  const [edges, setEdges] = useState<ReadonlyArray<Edge>>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // what a layout depends on, so a card moving column redraws the lines
  const layoutKey = tasks
    .map((task) => `${task.id}:${task.status}:${task.dependsOn.join('.')}`)
    .join('|');

  useLayoutEffect(() => {
    // the lines are drawn over the element they sit in: the columns' scrolling box
    const box = anchor.current?.parentElement;
    if (box === null || box === undefined) {
      return undefined;
    }
    const draw = (): void => {
      setEdges(measure(box, tasks));
      // the box's visible width, never its scroll width: the svg sits inside the box, so a scroll
      // width read from it would include the svg's own last width and could never shrink again
      setSize({ width: box.clientWidth, height: box.scrollHeight });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(box);
    return (): void => observer.disconnect();
    // `layoutKey` stands for the parts of `tasks` that change where a card sits
  }, [layoutKey]);

  const chain = selectedId === null ? null : chainOf(selectedId, tasks);
  const inChain = new Set(chain === null ? [] : [selectedId, ...chain.up, ...chain.down]);
  const focused = inChain.size > 1;
  const shown = edges.filter((edge) => {
    const highlighted = inChain.has(edge.taskId) && inChain.has(edge.dependsOn);
    return mode === 'all' || highlighted;
  });
  return (
    <svg
      ref={anchor}
      aria-hidden="true"
      width={size.width}
      height={size.height}
      className="pointer-events-none absolute top-0 left-0 z-[1] overflow-visible"
    >
      <defs>
        <marker
          id="link-open"
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M0 0L8 4L0 8z" className="fill-warn" />
        </marker>
        <marker
          id="link-ok"
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M0 0L8 4L0 8z" className="fill-ok" />
        </marker>
      </defs>
      {shown.map((edge) => {
        const highlighted = inChain.has(edge.taskId) && inChain.has(edge.dependsOn);
        return (
          <path
            key={edge.key}
            d={edge.path}
            markerEnd={`url(#link-${edge.satisfied ? 'ok' : 'open'})`}
            fill="none"
            strokeWidth={focused && highlighted ? 2.2 : 1.6}
            strokeDasharray={edge.satisfied ? '4 4' : undefined}
            className={cx(
              edge.satisfied ? 'stroke-ok' : 'stroke-warn',
              focused && !highlighted && 'opacity-[0.18]',
            )}
          />
        );
      })}
    </svg>
  );
};
