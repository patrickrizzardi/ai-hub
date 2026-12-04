import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef } from 'react';

import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';

/*
 * The side panel's shell (docs/mockups/notes.html): a header with the title and close, a body that
 * scrolls, and a footer that stays in view. On a phone the panel replaces the list, so the header
 * shows "‹ Notes" to go back and the footer's buttons fill its width.
 */
export const PanelFrame = ({
  label,
  title,
  titleId,
  onClose,
  footer,
  children,
}: {
  readonly label: string;
  readonly title: string;
  /** The item's id, as ItemId's header form, right after the title; left out for a new item. */
  readonly titleId?: ReactNode;
  readonly onClose: () => void;
  readonly footer: ReactNode;
  readonly children: ReactNode;
}): ReactElement => {
  const heading = useRef<HTMLHeadingElement>(null);
  // the panel replaces what had focus (the list on a phone, the row or New note button on a desktop), so keyboard and screen-reader users land on its title
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <aside
      aria-label={label}
      className="flex min-h-0 min-w-0 flex-col border-l border-line-solid bg-region max-[640px]:border-l-0"
    >
      <div className="flex min-h-[50px] items-center gap-2.5 border-b border-line px-[18px] py-3">
        <button
          type="button"
          onClick={onClose}
          className="hidden min-h-9 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-dim hover:text-fg max-[640px]:inline-flex"
        >
          <Icon name="left" size={14} />
          Notes
        </button>
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <h2
            ref={heading}
            tabIndex={-1}
            className="m-0 min-w-0 text-[14px] leading-[1.3] font-semibold text-fg outline-none"
          >
            {title}
          </h2>
          {titleId}
        </div>
        <IconButton aria-label="Close" onClick={onClose} className="size-7 max-[640px]:hidden">
          <Icon name="close" size={14} />
        </IconButton>
      </div>
      <div className="grid flex-1 content-start gap-[18px] overflow-y-auto px-[18px] pt-4 pb-6 max-[640px]:px-3.5">
        {children}
      </div>
      {footer === null ? null : (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line-solid bg-rail px-[18px] py-3 max-[640px]:px-3.5 max-[640px]:[&_button]:min-h-10 max-[640px]:[&_button]:flex-1">
          {footer}
        </div>
      )}
    </aside>
  );
};

/** The footer's quiet line: what the buttons do. Takes the room the buttons leave. */
export const FooterNote = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="min-w-40 flex-1 text-ui text-dim max-[640px]:basis-full">{children}</span>
);
