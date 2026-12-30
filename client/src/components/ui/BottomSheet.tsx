import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';

export const SheetOverlay = (): ReactElement => (
  <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
);

export const SheetGrabHandle = ({ className }: { readonly className?: string }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx('mx-auto mt-2 h-1 w-9 flex-none rounded-round bg-line-strong', className)}
  />
);

interface BottomSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: ReactElement;
  readonly title: string;
  readonly className?: string;
  readonly onOpenAutoFocus?: (event: Event) => void;
  readonly children: ReactNode;
}

export const BottomSheet = ({
  open,
  onOpenChange,
  trigger,
  title,
  className,
  onOpenAutoFocus,
  children,
}: BottomSheetProps): ReactElement => (
  <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
    <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
    <RadixDialog.Portal>
      <SheetOverlay />
      <RadixDialog.Content
        aria-describedby={undefined}
        {...(onOpenAutoFocus === undefined ? {} : { onOpenAutoFocus })}
        className={cx(
          'fixed inset-x-0 bottom-0 z-[21] flex flex-col rounded-t-sheet bg-surface-2 shadow-float ring-1 ring-line-strong',
          className,
        )}
      >
        <SheetGrabHandle />
        <div className="flex flex-none items-center justify-between px-4 pt-2">
          <RadixDialog.Title className="m-0 text-body leading-[1.3] font-semibold">
            {title}
          </RadixDialog.Title>
          <RadixDialog.Close
            aria-label="Close"
            className="grid size-11 place-items-center rounded-control text-dim hover:bg-hover hover:text-fg"
          >
            <Icon name="close" size={16} />
          </RadixDialog.Close>
        </div>
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  </RadixDialog.Root>
);
