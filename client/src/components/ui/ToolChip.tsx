import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

/** `add` is a value the change gives (green, "+"); `del` one it takes away (red, struck, "−"). */
export type ChipMark = 'add' | 'del';

interface ToolChipProps {
  readonly mark?: ChipMark;
  /**
   * Show the "+" or "−" and tell a screen reader "Added" or "Removed". Leave it off where every
   * value is new (a table of what a new item will have), so the tint alone says "this is set".
   */
  readonly signed?: boolean;
  /** Globs, models and other code-like values set in the mono face. */
  readonly mono?: boolean;
  readonly children: ReactNode;
}

const marks: Record<ChipMark, { chip: string; sign: string; word: string }> = {
  add: { chip: 'bg-ok-soft text-ok ring-1 ring-ok-edge ring-inset', sign: '+', word: 'Added: ' },
  del: {
    chip: 'bg-crit-soft text-crit ring-1 ring-crit-edge line-through ring-inset',
    sign: '−',
    word: 'Removed: ',
  },
};

/**
 * One value in a list a change edits, such as a tool or a role. A marked chip carries
 * its sign and says "Added" or "Removed" to a screen reader, so colour is never the only signal.
 */
export const ToolChip = ({
  mark,
  signed = true,
  mono = false,
  children,
}: ToolChipProps): ReactElement => {
  const marked = mark === undefined ? null : marks[mark];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-[5px] rounded-chip px-[7px] py-[3px] leading-[1.3] font-medium [overflow-wrap:anywhere]',
        mono ? 'font-mono text-meta' : 'text-small',
        marked === null ? 'bg-surface-2 text-prose' : marked.chip,
      )}
    >
      {marked === null || !signed ? null : (
        <>
          <span aria-hidden="true">{marked.sign}</span>
          <span className="sr-only">{marked.word}</span>
        </>
      )}
      {children}
    </span>
  );
};
