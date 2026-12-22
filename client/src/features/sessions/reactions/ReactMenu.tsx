import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { REACTION_RETIRED_MESSAGE } from '@shared/validation/Reaction';

import { Icon } from '@/components/ui/Icon';
import { ReactButton } from '@/components/ui/ReactionChip';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { EmojiPicker } from './EmojiPicker';
import { rememberRecent } from './recentEmoji';
import type { ReactionTarget } from './ReactionsContext';
import { useReactions } from './ReactionsContext';

const phoneQuery = '(max-width: 639.98px)';

const subjects = { message: 'message', image: 'image', file: 'file' } as const;

export const ReactMenu = ({
  target,
  className,
}: {
  readonly target: ReactionTarget;
  readonly className?: string;
}): ReactElement | null => {
  const reactions = useReactions();
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(phoneQuery);
  if (reactions === null) {
    return null;
  }
  if (reactions.retired) {
    return (
      <ReactButton
        disabledReason={REACTION_RETIRED_MESSAGE}
        {...(className === undefined ? {} : { className })}
      />
    );
  }
  const label = `React to this ${subjects[target.kind]}`;
  const trigger = <ReactButton {...(className === undefined ? {} : { className })} />;
  const picker = (
    <EmojiPicker
      phone={phone}
      onPick={(char) => {
        rememberRecent(char);
        reactions.add(target, char);
        setOpen(false);
      }}
    />
  );
  if (phone) {
    return (
      <RadixDialog.Root open={open} onOpenChange={setOpen}>
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
          <RadixDialog.Content
            aria-describedby={undefined}
            className="fixed inset-x-0 bottom-0 z-[21] flex flex-col rounded-t-sheet bg-surface-2 pb-2 shadow-float ring-1 ring-line-strong"
          >
            <span
              aria-hidden="true"
              className="mx-auto mt-2 h-1 w-9 flex-none rounded-round bg-line-strong"
            />
            <div className="flex flex-none items-center justify-between px-4 pt-2">
              <RadixDialog.Title className="m-0 text-body leading-[1.3] font-semibold">
                {label}
              </RadixDialog.Title>
              <RadixDialog.Close
                aria-label="Close"
                className="grid size-11 place-items-center rounded-control text-dim hover:bg-hover hover:text-fg"
              >
                <Icon name="close" size={16} />
              </RadixDialog.Close>
            </div>
            {picker}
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
          aria-label={label}
          align="start"
          sideOffset={4}
          collisionPadding={16}
          className="z-30 w-[332px] max-w-[calc(100vw-32px)] animate-picker-in rounded-control bg-surface-2 shadow-float ring-1 ring-line-strong"
        >
          {picker}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
