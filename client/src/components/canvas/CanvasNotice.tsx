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
  readonly edge: NoticeEdge;
  readonly role?: 'status' | 'alert' | undefined;
  readonly style?: CSSProperties;
  readonly className?: string;
  readonly children: ReactNode;
}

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
