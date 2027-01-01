import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SheetRow } from '@/components/ui/SheetRow';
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
export const ContentsMenu = ({
  model,
  row = false,
}: {
  readonly model: ContentsModel;
  readonly row?: boolean;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const smallScreen = useMediaQuery(phoneQuery);
  const phone = smallScreen || row;
  const searchRef = useRef<HTMLInputElement>(null);
  const close = (): void => setOpen(false);
  const trigger = row ? (
    <SheetRow
      icon={<Icon name="contents" size={18} />}
      label="Contents"
      trailing={model.points.length}
    />
  ) : (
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
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        trigger={trigger}
        title="Contents"
        onOpenAutoFocus={focusSearch}
        className="h-[min(88dvh,640px)]"
      >
        <ContentsPanel model={model} onChosen={close} phone searchRef={searchRef} />
      </BottomSheet>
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
