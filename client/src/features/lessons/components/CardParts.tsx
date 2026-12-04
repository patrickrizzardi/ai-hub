import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

/*
 * The parts a card of the Lessons page is made of, shared by the hub suggestion's card
 * (SuggestionCard.tsx), the lesson's (LessonCard.tsx) and the plan's (PlanList.tsx): the box, the
 * title with its pill, a quiet line under it, the note a reason is kept in, and the last row that
 * holds who wrote it and the buttons.
 */

/** On a phone the buttons stretch and are tall enough to touch. */
export const cardActionButton = 'max-[720px]:min-h-11 max-[720px]:flex-1';

/** The card's box; with a panel open on it, its edge is a step stronger. */
export const CardShell = ({
  label,
  panelOpen = false,
  children,
}: {
  readonly label: string;
  readonly panelOpen?: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <article
    aria-label={label}
    className={cx(
      'grid gap-2.5 rounded-control bg-surface px-4 py-3.5 ring-1 ring-inset max-[720px]:px-3.5',
      panelOpen ? 'ring-line-strong' : 'ring-line',
    )}
  >
    {children}
  </article>
);

/** The title, its pill and id; on a phone they sit over the title, as the mockup draws it. */
export const CardHead = ({
  title,
  pill,
  itemId,
}: {
  readonly title: ReactNode;
  readonly pill: ReactNode;
  /** The card's ItemId, in its header form; it sits beside the pill. */
  readonly itemId?: ReactNode;
}): ReactElement => (
  <div className="flex items-start gap-2.5 max-[720px]:flex-col-reverse max-[720px]:gap-2">
    <h3 className="m-0 min-w-0 flex-1 text-body leading-[1.35] font-medium break-words text-fg">
      {title}
    </h3>
    <div className="flex flex-none items-center gap-2.5">
      {itemId}
      {pill}
    </div>
  </div>
);

/** The quiet line under the title that says what the card is about: "About the tool …". */
export const CardAbout = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex items-center gap-2 text-small text-faint">{children}</div>
);

/** The note a status reason is kept in. */
export const ReasonNote = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 rounded-chip bg-surface-2 px-2.5 py-[7px] text-label leading-normal break-words whitespace-pre-wrap text-dim">
    {children}
  </p>
);

/**
 * The card's last row: its byline, and its buttons. With a panel open the buttons are the panel's,
 * and on a phone they come before the line, under the panel's fields.
 */
export const CardFooter = ({
  byline,
  panelOpen = false,
  children,
}: {
  readonly byline: ReactNode;
  readonly panelOpen?: boolean;
  readonly children?: ReactNode;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-small text-faint [&_b]:font-medium [&_b]:text-dim">
    <span className={cx(panelOpen && 'max-[720px]:order-2')}>{byline}</span>
    <span
      className={cx(
        'ml-auto flex gap-1.5 max-[720px]:ml-0 max-[720px]:w-full',
        panelOpen && 'max-[720px]:order-1',
      )}
    >
      {children}
    </span>
  </div>
);
