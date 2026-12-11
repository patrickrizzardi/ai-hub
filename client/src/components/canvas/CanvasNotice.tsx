import type { CSSProperties, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

export type NoticeEdge = 'delegate' | 'consult' | 'observe' | 'crit' | 'acc';

const edges: Record<NoticeEdge, string> = {
  delegate: 'border-l-line-delegate',
  consult: 'border-l-line-consult',
  observe: 'border-l-line-observe',
  crit: 'border-l-crit',
  acc: 'border-l-acc',
};

interface CanvasNoticeProps {
  /** The colour of the 2px left edge: a line kind, red for a refusal, cyan otherwise. */
  readonly edge: NoticeEdge;
  readonly role?: 'status' | 'alert' | undefined;
  /** Screen position inside the canvas, in px. */
  readonly style?: CSSProperties;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A small card over the canvas at screen size whatever the zoom: the toast at the foot, the line's
 * popover, the bubble that explains a refused drop. It is not a Dialog (nothing is blocked) and not
 * a Tooltip (it holds buttons and stays until dismissed).
 */
export const CanvasNotice = ({
  edge,
  role,
  style,
  className,
  children,
}: CanvasNoticeProps): ReactElement => (
  <div
    data-canvas-control
    role={role}
    style={style}
    className={cx(
      'absolute rounded-control border-l-2 bg-surface-2 text-label leading-[1.4] ring-1 ring-line ring-inset',
      edges[edge],
      className,
    )}
  >
    {children}
  </div>
);
