import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { REACTION_RETIRED_MESSAGE } from '@shared/validation/Reaction';

import { BottomSheet } from '@/components/ui/BottomSheet';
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
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        trigger={trigger}
        title={label}
        className="pb-2"
      >
        {picker}
      </BottomSheet>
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
