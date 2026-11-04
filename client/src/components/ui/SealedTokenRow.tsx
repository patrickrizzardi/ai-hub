import type { ReactElement, ReactNode } from 'react';

import { Icon } from './Icon';

interface SealedTokenRowProps {
  /** What the hub holds, never the value: "Sealed · saved 2 Nov". */
  readonly label: ReactNode;
  /** The actions on the sealed value, such as Replace token and Remove token. */
  readonly actions?: ReactNode;
  /** Names the row for screen readers, such as "Token". */
  readonly 'aria-label'?: string;
}

/**
 * A write-only value the hub holds, in a field's place: a padlock, when it was saved, and what can
 * be done to it. The value itself is never shown, so there is nothing to reveal or copy.
 */
export const SealedTokenRow = ({ label, actions, ...rest }: SealedTokenRowProps): ReactElement => (
  <div
    role="group"
    aria-label={rest['aria-label']}
    className="flex flex-wrap items-center gap-2.5 rounded-control bg-bg px-3 py-2 ring-1 ring-line ring-inset"
  >
    <Icon name="lock" size={15} className="text-dim" />
    {/* the label sizes to its text, so a long row wraps its actions below instead of squeezing it */}
    <span className="min-w-0 flex-[1_1_auto] text-ui leading-[1.3] text-prose">{label}</span>
    {actions === undefined ? null : <span className="flex flex-wrap gap-1.5">{actions}</span>}
  </div>
);
