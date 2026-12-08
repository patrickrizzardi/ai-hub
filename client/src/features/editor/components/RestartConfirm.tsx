import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';

import type { WorktreeRow } from '../logic/worktrees';
import { PopoverCaret } from './PopoverCaret';

/**
 * What the owner last saw an agent write in its worktree: how long ago and which file; the Unlock
 * confirm names it so the owner knows the agent is working there right now.
 */
export interface LastWrite {
  readonly secondsAgo: number;
  readonly path: string;
}

const boldTerminals = <b className="font-semibold text-fg">open terminals close</b>;

/** `who`'s name for the confirm: the agent's name, or a plain "This agent" when its session is gone. */
const agentName = (row: WorktreeRow): string => row.who ?? 'This agent';

const Unlock = ({
  row,
  lastWrite,
}: {
  readonly row: WorktreeRow;
  readonly lastWrite: LastWrite | null;
}): ReactElement => (
  <ul className="m-0 grid list-disc gap-1.5 pl-[18px] text-ui leading-[1.45] text-prose">
    <li>
      Your saves will land on <code className="font-mono text-label">{row.worktree.branch}</code>
      {row.running ? ` while ${agentName(row)} is still working in it` : ''}
      {lastWrite === null ? null : (
        <>
          {' '}
          (last write {lastWrite.secondsAgo} s ago,{' '}
          <code className="font-mono text-label">{lastWrite.path.split('/').at(-1)}</code>)
        </>
      )}
      .
    </li>
    <li>
      VS Code restarts to unlock it, for about 2 s. Tabs, cursors and unsaved changes come back;{' '}
      {boldTerminals}.
    </li>
    <li>Lock it again at any time (one more restart).</li>
  </ul>
);

const Lock = ({ row }: { readonly row: WorktreeRow }): ReactElement => (
  <ul className="m-0 grid list-disc gap-1.5 pl-[18px] text-ui leading-[1.45] text-prose">
    <li>
      Your saves stop landing on <code className="font-mono text-label">{row.worktree.branch}</code>
      . What you typed there is already saved (autosave runs every second).
    </li>
    <li>
      VS Code restarts to lock it, for about 2 s. Tabs and cursors come back; {boldTerminals}.
    </li>
  </ul>
);

/**
 * The popover that asks before VS Code restarts to unlock or lock an agent's worktree
 * (ui-standards "Editor"): 440px, Esc and Cancel close it, focus starts on Cancel. The trigger is
 * the element the caller passes, which the popover hangs under.
 */
export const RestartConfirm = ({
  kind,
  row,
  lastWrite,
  open,
  onOpenChange,
  onConfirm,
  children,
}: {
  readonly kind: 'unlock' | 'lock';
  readonly row: WorktreeRow;
  readonly lastWrite: LastWrite | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
  /** One element the popover is anchored to; a plain trigger the caller toggles `open` with. */
  readonly children: ReactNode;
}): ReactElement => {
  const who = row.who ?? 'this agent';
  const titleId = `restart-confirm-${kind}-${row.worktree.id}`;
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Anchor asChild>{children}</RadixPopover.Anchor>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-labelledby={titleId}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement)
              .querySelector<HTMLElement>('[data-cancel]')
              ?.focus();
          }}
          className="relative z-30 grid w-[440px] max-w-[calc(100vw-24px)] gap-3 rounded-control bg-surface-2 p-4 text-left shadow-[0_12px_32px_rgb(0_0_0/0.55)] ring-1 ring-line-strong"
        >
          <PopoverCaret fromRight={15} />
          <h4 id={titleId} className="m-0 text-[15px] leading-[1.35] font-semibold">
            {kind === 'unlock'
              ? `Unlock ${who === 'this agent' ? who : `${who}’s`} worktree?`
              : `Lock ${who === 'this agent' ? who : `${who}’s`} worktree again?`}
          </h4>
          {kind === 'unlock' ? <Unlock row={row} lastWrite={lastWrite} /> : <Lock row={row} />}
          <div className="flex justify-end gap-2">
            <RadixPopover.Close asChild>
              <Button data-cancel="" variant="ghost" size="sm">
                Cancel
              </Button>
            </RadixPopover.Close>
            <Button
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onConfirm();
              }}
            >
              {kind === 'unlock' ? 'Unlock and restart' : 'Lock and restart'}
            </Button>
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
