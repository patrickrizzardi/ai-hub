import type { ReactElement } from 'react';

import type { TaskStatus } from '@shared/validation/Board';

import { cx } from '@/lib/cx';

const Tick = (): ReactElement => (
  <svg
    viewBox="0 0 24 24"
    width={11}
    height={11}
    fill="none"
    stroke="currentColor"
    strokeWidth={4}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const Glyph = ({ children }: { readonly children: ReactElement }): ReactElement => (
  <svg
    viewBox="0 0 24 24"
    width={11}
    height={11}
    fill="none"
    stroke="currentColor"
    strokeWidth={3.2}
    strokeLinecap="round"
  >
    {children}
  </svg>
);

const MarchingEdge = (): ReactElement => (
  <svg className="absolute inset-0 overflow-visible" viewBox="0 0 15 15" width={15} height={15}>
    <rect
      className="animate-march fill-none stroke-acc"
      x={0.75}
      y={0.75}
      width={13.5}
      height={13.5}
      rx={3.25}
      pathLength={50}
      strokeWidth={1.5}
      strokeDasharray="3 2"
    />
  </svg>
);

const boxLook: Record<TaskStatus, string> = {
  backlog: 'ring-[1.5px] ring-control-edge ring-inset',
  queued: 'bg-acc',
  inProgress: '',
  needsReview: 'text-acc ring-[1.5px] ring-acc ring-inset',
  inReview: 'text-acc',
  done: 'bg-dim text-bg',
  blocked: 'text-crit ring-[1.5px] ring-crit ring-inset',
  parked: 'text-dim ring-[1.5px] ring-control-edge ring-inset',
  cancelled: 'text-dim ring-[1.5px] ring-control-edge ring-inset',
};

const inside: Record<TaskStatus, ReactElement | null> = {
  backlog: null,
  queued: null,
  inProgress: null,
  needsReview: <Tick />,
  inReview: <Tick />,
  done: <Tick />,
  blocked: (
    <Glyph>
      <path d="M12 5.5v8M12 18.6v.2" />
    </Glyph>
  ),
  parked: (
    <Glyph>
      <path d="M9 7v10M15 7v10" />
    </Glyph>
  ),
  cancelled: (
    <Glyph>
      <path d="M7.5 7.5l9 9M16.5 7.5l-9 9" />
    </Glyph>
  ),
};

export const StatusBox = ({ status }: { readonly status: TaskStatus }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'relative mt-0.5 grid size-[15px] flex-none place-items-center rounded-box',
      boxLook[status],
    )}
  >
    {status === 'inProgress' || status === 'inReview' ? <MarchingEdge /> : null}
    {inside[status]}
  </span>
);
