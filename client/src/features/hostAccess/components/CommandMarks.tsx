import type { ReactElement } from 'react';

import type {
  HostCommandEventKind,
  HostCommandLevel,
  HostCommandStatus,
} from '@shared/validation/HostCommand';
import { cx } from '@/lib/cx';

import { eventWords, statusWords } from '../logic/commandLog';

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

const eventLook: Record<HostCommandEventKind, { text: string; glyph: string }> = {
  requested: { text: 'text-acc', glyph: '◇' },
  approved: { text: 'text-ok', glyph: '◆' },
  rejected: { text: 'text-crit', glyph: '⊘' },
  replaced: { text: 'text-dim', glyph: '⇄' },
  withdrawn: { text: 'text-dim', glyph: '⊘' },
  refused: { text: 'text-warn', glyph: '⊗' },
};

/** An access event's mark: a shape and a word never shared with a command status. */
export const EventMark = ({ kind }: { readonly kind: HostCommandEventKind }): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 font-mono text-meta font-medium whitespace-nowrap',
      eventLook[kind].text,
    )}
  >
    <span aria-hidden="true">{eventLook[kind].glyph}</span>
    {eventWords[kind]}
  </span>
);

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
