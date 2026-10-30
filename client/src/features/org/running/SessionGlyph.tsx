import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { stateInfo } from './runStates';
import type { RunState } from './sessionTrees';

/* The 10px mark of each state, ported from the mockup's glyph set. */
const art: Record<RunState, ReactElement> = {
  run: <circle cx="5" cy="5" r="3" fill="currentColor" />,
  need: <circle cx="5" cy="5" r="3.5" fill="currentColor" />,
  wait: <circle cx="5" cy="5" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  idle: <circle cx="5" cy="5" r="2.2" fill="currentColor" />,
  done: (
    <path
      d="M1.8 5.4l2.2 2.3 4.2-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  fail: (
    <path
      d="M2.4 2.4l5.2 5.2M7.6 2.4L2.4 7.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
  ),
  stall: (
    <path
      d="M5 1.8v4.2M5 8.1v.1"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  ),
  stop: <rect x="2.4" y="2.4" width="5.2" height="5.2" rx=".6" fill="currentColor" />,
};

const tones: Record<RunState, string> = {
  run: 'text-acc animate-pulse-dot',
  need: 'text-warn animate-pulse-dot',
  wait: 'text-acc-deep',
  idle: 'text-faint',
  done: 'text-ok',
  fail: 'text-crit',
  stall: 'text-warn',
  stop: 'text-dim',
};

/** The mark in front of a session: cyan and pulsing while it works, amber when it needs you, and so on. */
export const SessionGlyph = ({ state }: { readonly state: RunState }): ReactElement => (
  <span
    role="img"
    aria-label={stateInfo[state].label}
    className={cx('grid size-2.5 flex-none place-items-center', tones[state])}
  >
    <svg viewBox="0 0 10 10" className="block size-2.5" aria-hidden="true">
      {art[state]}
    </svg>
  </span>
);
