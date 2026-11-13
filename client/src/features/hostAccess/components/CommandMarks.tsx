import type { ReactElement } from 'react';

import type { HostCommandLevel, HostCommandStatus } from '@shared/validation/HostCommand';
import { cx } from '@/lib/cx';

import { statusWords } from '../logic/commandLog';

/** Observe is a hollow circle, admin a filled square: the shape says it as the word does. */
export const LevelMark = ({ level }: { readonly level: HostCommandLevel }): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-[5px] font-mono text-micro whitespace-nowrap',
      level === 'admin' ? 'text-fg' : 'text-dim',
    )}
  >
    <span
      aria-hidden="true"
      className={cx(
        'size-[7px] flex-none',
        level === 'admin' ? 'bg-fg' : 'rounded-round border-[1.5px] border-dim',
      )}
    />
    {level}
  </span>
);

const statusLook: Record<HostCommandStatus, { text: string; glyph: string }> = {
  running: { text: 'text-acc', glyph: '●' },
  done: { text: 'text-ok', glyph: '✓' },
  failed: { text: 'text-crit', glyph: '✕' },
  interrupted: { text: 'text-warn', glyph: '▲' },
  detachedPending: { text: 'text-prose', glyph: '◌' },
};

/** A command's status as a glyph and a word, so colour is never alone. Running pulses while live. */
export const StatusMark = ({ status }: { readonly status: HostCommandStatus }): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 font-mono text-meta font-medium whitespace-nowrap',
      statusLook[status].text,
    )}
  >
    <span aria-hidden="true" className={cx(status === 'running' && 'animate-pulse-dot')}>
      {statusLook[status].glyph}
    </span>
    {statusWords[status]}
  </span>
);
