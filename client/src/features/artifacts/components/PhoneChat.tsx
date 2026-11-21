import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

import { MarkBadge } from './Atoms';

interface PhoneChatProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly chatName: string;
  readonly unsent: number;
  /** The chat panel, shown in the sheet. */
  readonly children: ReactNode;
}

/**
 * Below a desktop's width the chat collapses into a bar at the foot ("Chat with … · ③ to attach");
 * tapping it opens the chat as a sheet at 78% height over a scrim, which the close button and a tap
 * on the scrim close.
 */
export const PhoneChat = ({
  open,
  onOpenChange,
  chatName,
  unsent,
  children,
}: PhoneChatProps): ReactElement => (
  <>
    <div className="flex flex-none items-center gap-2.5 border-t border-line-solid bg-rail px-2.5 py-2">
      <Button
        variant="secondary"
        aria-expanded={open}
        onClick={() => onOpenChange(true)}
        className="min-h-11 flex-1 justify-start"
      >
        <Icon name="chat" size={14} />
        Chat with {chatName}
        {unsent > 0 ? (
          <span className="ml-auto inline-flex items-center gap-1.5 text-label text-mark">
            <MarkBadge number={unsent} />
            to attach
          </span>
        ) : null}
      </Button>
    </div>
    {open ? (
      <>
        <div
          aria-hidden="true"
          onClick={() => onOpenChange(false)}
          className="fixed inset-0 z-20 bg-scrim"
        />
        <div
          role="dialog"
          aria-label="Chat"
          className="fixed inset-x-0 bottom-0 z-30 flex h-[78%] flex-col rounded-t-sheet bg-rail shadow-float ring-1 ring-line-strong ring-inset"
        >
          <div className="flex items-center gap-2 px-3.5 pt-2">
            <b className="mt-2 text-body font-semibold">Chat</b>
            <Button
              variant="ghost"
              iconOnly
              aria-label="Close chat"
              onClick={() => onOpenChange(false)}
              className="ml-auto size-11"
            >
              <Icon name="close" size={16} />
            </Button>
          </div>
          {children}
        </div>
      </>
    ) : null}
  </>
);
