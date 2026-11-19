import * as RadixTooltip from '@radix-ui/react-tooltip';
import type { ReactElement, ReactNode } from 'react';

/** Wrap the app once; every Tooltip below shares its open delay. */
export const TooltipProvider = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <RadixTooltip.Provider delayDuration={250} skipDelayDuration={150}>
    {children}
  </RadixTooltip.Provider>
);

interface TooltipProps {
  /** The explanation. Anything that could be read two ways carries one. */
  readonly content: ReactNode;
  /** One focusable element; it becomes the trigger and keeps its own role and name. */
  readonly children: ReactElement;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
  /** Where the tip sits along its side of the trigger: centred, or flush with its start or end. */
  readonly align?: 'start' | 'center' | 'end';
  /** Held shut or open by the caller; leave out (with `onOpenChange`) to open on hover and focus. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

export const Tooltip = ({
  content,
  children,
  side = 'top',
  align = 'center',
  open,
  onOpenChange,
}: TooltipProps): ReactElement => (
  <RadixTooltip.Root
    {...(open === undefined ? {} : { open })}
    {...(onOpenChange === undefined ? {} : { onOpenChange })}
  >
    <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
    <RadixTooltip.Portal>
      <RadixTooltip.Content
        side={side}
        align={align}
        sideOffset={6}
        className="z-[1000] max-w-[300px] rounded-control bg-tip px-2.5 py-2 text-label leading-[1.45] font-normal text-fg ring-1 ring-line"
      >
        {content}
      </RadixTooltip.Content>
    </RadixTooltip.Portal>
  </RadixTooltip.Root>
);
