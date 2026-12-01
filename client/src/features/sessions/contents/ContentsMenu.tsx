import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { ContentsPanel } from './ContentsPanel';
import type { ContentsModel } from './useContentsModel';

/** Below Tailwind's `sm` the menu is a bottom sheet. */
const phoneQuery = '(max-width: 639.98px)';

/**
 * The session's table of contents as a header button and menu, for a chat area too narrow for the
 * outline (and for a phone, where the menu is a bottom sheet). The button shows how many points
 * there are; the menu has search and jumps the chat to the point chosen. The page hides the button
 * while the outline shows.
 */
export const ContentsMenu = ({ model }: { readonly model: ContentsModel }): ReactElement => {
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(phoneQuery);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = (): void => setOpen(false);
  const trigger = (
    <Button
      variant="secondary"
      size="sm"
      className="aria-expanded:bg-acc-soft aria-expanded:text-acc aria-expanded:ring-acc max-sm:min-h-11"
    >
      <Icon name="contents" size={15} />
      Contents
      <span className="font-mono text-meta text-acc">{model.points.length}</span>
      <Icon name="chevron" size={13} className="rotate-90" />
    </Button>
  );
  const focusSearch = (event: Event): void => {
    // the search is the surface's first tabbable, but a sheet's Close comes first in its markup
    event.preventDefault();
    searchRef.current?.focus();
  };

  if (phone) {
    return (
      <RadixDialog.Root open={open} onOpenChange={setOpen}>
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
          <RadixDialog.Content
            aria-describedby={undefined}
            onOpenAutoFocus={focusSearch}
            className="fixed inset-x-0 bottom-0 z-[21] flex h-[min(88dvh,640px)] flex-col rounded-t-sheet bg-surface-2 shadow-float ring-1 ring-line-strong"
          >
            <span
              aria-hidden="true"
              className="mx-auto mt-2 h-1 w-9 flex-none rounded-round bg-line-strong"
            />
            <div className="flex flex-none items-center justify-between px-4 pt-2">
              <RadixDialog.Title className="m-0 text-body leading-[1.3] font-semibold">
                Contents
              </RadixDialog.Title>
              <RadixDialog.Close
                aria-label="Close"
                className="grid size-11 place-items-center rounded-control text-dim hover:bg-hover hover:text-fg"
              >
                <Icon name="close" size={16} />
              </RadixDialog.Close>
            </div>
            <ContentsPanel model={model} onChosen={close} phone searchRef={searchRef} />
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    );
  }

  return (
    <RadixPopover.Root open={open} onOpenChange={setOpen}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          role="dialog"
          aria-label="Session contents"
          align="start"
          sideOffset={4}
          collisionPadding={16}
          onOpenAutoFocus={focusSearch}
          className="z-30 flex max-h-[min(520px,calc(100dvh-96px))] w-[420px] max-w-[calc(100vw-32px)] flex-col rounded-control bg-surface-2 shadow-float ring-1 ring-line-strong"
        >
          <ContentsPanel model={model} onChosen={close} phone={false} searchRef={searchRef} />
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
