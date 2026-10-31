import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode } from 'react';

import { Icon } from './Icon';

interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  /** One line under the title; also the dialog's accessible description. */
  readonly description?: string;
  readonly children: ReactNode;
  /** The action row at the foot, right-aligned (Cancel, Save). */
  readonly footer?: ReactNode;
  /** A line under the action row, such as the reason the server refused what the buttons did. */
  readonly notice?: ReactNode;
}

/** A modal over a scrim. Focus is trapped and returns to what opened it; Escape closes it. */
export const Dialog = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  notice,
}: DialogProps): ReactElement => (
  <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
      <RadixDialog.Content
        {...(description === undefined ? { 'aria-describedby': undefined } : {})}
        className="fixed top-1/2 left-1/2 z-[21] flex max-h-[80%] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-control bg-surface-2 ring-1 ring-line"
      >
        <div className="flex items-start justify-between gap-3 px-[18px] pt-4 pb-3">
          <div className="grid gap-1">
            <RadixDialog.Title className="m-0 text-body leading-[1.3] font-semibold">
              {title}
            </RadixDialog.Title>
            {description === undefined ? null : (
              <RadixDialog.Description className="m-0 text-ui leading-[1.4] text-dim">
                {description}
              </RadixDialog.Description>
            )}
          </div>
          <RadixDialog.Close
            aria-label="Close"
            className="grid size-[30px] flex-none place-items-center rounded-control text-dim hover:bg-hover hover:text-fg"
          >
            <Icon name="close" size={16} />
          </RadixDialog.Close>
        </div>
        <div className="grid gap-3 overflow-auto px-[18px] pb-3.5">{children}</div>
        {footer === undefined ? null : (
          <div className="flex items-center justify-end gap-2 border-t border-line px-[18px] py-3">
            {footer}
          </div>
        )}
        {notice === undefined ? null : <div className="px-[18px] pb-3.5">{notice}</div>}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  </RadixDialog.Root>
);
