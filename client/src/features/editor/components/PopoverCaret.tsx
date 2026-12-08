import type { ReactElement } from 'react';

/**
 * The small notch on a popover's top edge that points at what opened it. The popover aligns its
 * right edge to the control's, so the notch sits `fromRight` px in from that edge. It is a square
 * turned 45°: its top and left borders draw the notch's two sides and its fill covers the
 * popover's own ring where they meet. The popover must be positioned (`relative`).
 */
export const PopoverCaret = ({ fromRight }: { readonly fromRight: number }): ReactElement => (
  <i
    aria-hidden="true"
    style={{ right: fromRight }}
    className="pointer-events-none absolute -top-[6px] size-2.5 rotate-45 border-t border-l border-line-strong bg-surface-2"
  />
);
