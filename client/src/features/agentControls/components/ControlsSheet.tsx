import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode, RefObject } from 'react';
import { useEffect, useRef } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

interface ControlsSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** amber for Stop, red for Kill: the icon tile, the edge and the primary follow it. */
  readonly tone: 'warn' | 'crit';
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  /** Whether the list is following the hub live: the "live" dot. */
  readonly live: boolean;
  /** The control the dialog opens on: Stop's primary, Kill's Cancel. */
  readonly focusRef: RefObject<HTMLElement | null>;
  /**
   * False while the control in `focusRef` is disabled (Stop's primary waits for the list): focus
   * moves to it the moment it is ready, if the user has not moved it on first.
   */
  readonly focusReady?: boolean;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

/**
 * The frame of the Stop and Kill dialogs (the approved mockup's frames 3, 4 and 6): a centred 820 px
 * dialog on a desktop and a bottom sheet with a sticky foot on a phone. Esc, the scrim and Close end
 * it with nothing done. Focus opens on `focusRef`, and returns to what opened it.
 */
export const ControlsSheet = ({
  open,
  onOpenChange,
  tone,
  icon,
  title,
  description,
  live,
  focusRef,
  focusReady = true,
  children,
  footer,
}: ControlsSheetProps): ReactElement => {
  const content = useRef<HTMLDivElement>(null);
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (!open) focusedOnce.current = false;
    if (!open || !focusReady || focusedOnce.current) return;
    focusedOnce.current = true;
    const active = document.activeElement;
    // Focus is still on whatever opened the dialog, or on the dialog itself: the user has not moved it on.
    const insideContent = content.current?.contains(active) === true;
    if (!insideContent || active === content.current) focusRef.current?.focus();
  }, [open, focusReady, focusRef]);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
        <RadixDialog.Content
          ref={content}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusRef.current?.focus();
          }}
          className={cx(
            'fixed z-[21] flex flex-col bg-surface-2 shadow-[0_24px_60px_rgb(0_0_0/0.6)] ring-1',
            tone === 'crit' ? 'ring-crit-edge' : 'ring-line-strong',
            'top-1/2 left-1/2 max-h-[min(88dvh,820px)] w-[820px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-control',
            'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-h-[88dvh] max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-sheet max-sm:rounded-b-none',
          )}
        >
          <span
            aria-hidden="true"
            className="mx-auto mt-2 hidden h-1 w-9 flex-none rounded-round bg-line-strong max-sm:block"
          />
          <div className="grid flex-none grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 px-[18px] pt-4 pb-3 max-sm:px-4 max-sm:pt-3">
            <span
              className={cx(
                'grid size-[30px] place-items-center rounded-control',
                tone === 'crit' ? 'bg-crit-soft text-crit' : 'bg-warn-soft text-warn',
              )}
            >
              {icon}
            </span>
            <div className="grid gap-1">
              <RadixDialog.Title className="m-0 text-heading leading-[1.3] font-semibold">
                {title}
              </RadixDialog.Title>
              <RadixDialog.Description className="m-0 max-w-[70ch] text-ui leading-[1.4] text-prose">
                {description}
              </RadixDialog.Description>
            </div>
            <div className="flex flex-col items-end gap-2">
              <RadixDialog.Close
                aria-label="Close"
                className="grid size-6 place-items-center rounded-control text-dim hover:bg-hover hover:text-fg max-sm:size-8"
              >
                <Icon name="close" size={16} />
              </RadixDialog.Close>
              {live ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-micro leading-none text-dim">
                  <i className="size-1.5 animate-pulse-dot rounded-round bg-ok motion-reduce:animate-none" />
                  live
                </span>
              ) : null}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto border-t border-line">{children}</div>
          <div className="flex flex-none flex-col gap-2 border-t border-line px-[18px] pt-3.5 pb-4 max-sm:px-4 max-sm:pb-[18px]">
            {footer}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
};
