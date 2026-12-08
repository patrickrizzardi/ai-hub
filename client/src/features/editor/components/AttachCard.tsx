import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { useNow } from '@/lib/clock';
import type { PresenceEntry, WorktreeLive } from '@shared/validation/LiveWork';

import { secondsSince } from '../logic/clock';
import type { Lane } from '../logic/lanes';
import { activePresence } from '../logic/liveWork';
import type { WorktreeRow } from '../logic/worktrees';
import { LaneBadge } from './LaneBadge';
import { statusWords, StripStatus } from './StripStatus';
import { PopoverCaret } from './PopoverCaret';

/** A changed file's presence mark: "◎ reading · 4s" while inside its hold, else nothing. */
const PresenceMark = ({
  entry,
  now,
}: {
  readonly entry: PresenceEntry;
  readonly now: number;
}): ReactElement => (
  <span
    className={
      entry.kind === 'editing' ? 'flex-none text-meta text-ok' : 'flex-none text-meta text-read'
    }
  >
    {entry.kind === 'editing' ? '✎ editing' : '◎ reading'} · {secondsSince(entry.at, now)}s
  </span>
);

/**
 * The card an unattached strip opens (ui-standards "Editor"): the worktree, why it is not in VS Code,
 * its changed files from the live feed (opening one attaches, then goes to it), and "Attach and
 * restart". The files are the live feed's, so they are as current as the strip.
 */
export const AttachCard = ({
  row,
  lane,
  live,
  presence,
  open,
  onOpenChange,
  onAttach,
  children,
}: {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly live: WorktreeLive | undefined;
  readonly presence: ReadonlyArray<PresenceEntry>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * Restarts VS Code with every worktree attached. Opening one of the files is the same press: VS
   * Code runs in a frame of another origin, so nothing can tell it which file to open afterwards.
   */
  readonly onAttach: () => void;
  /** The one element the card hangs under: the strip. */
  readonly children: ReactNode;
}): ReactElement => {
  const now = useNow();
  const marks = activePresence(presence, now).filter(
    (entry) => entry.worktreeId === row.worktree.id,
  );
  const files = live?.files ?? [];
  const attach = (): void => {
    onOpenChange(false);
    onAttach();
  };
  const titleId = `attach-card-${row.worktree.id}`;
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
          <div className="flex items-center gap-2">
            <LaneBadge lane={lane} />
            <b id={titleId} className="text-ui leading-[1.4] font-semibold">
              {row.who ?? 'Agent'}
            </b>
            <StripStatus row={row} pulse={false} className="text-small leading-[1.4]" />
            <span className="sr-only">{statusWords(row)}</span>
            <span className="min-w-0 flex-1 truncate text-right font-mono text-small text-dim">
              {row.worktree.branch}
            </span>
          </div>
          <p className="m-0 text-ui leading-[1.45] text-prose">
            Not in VS Code yet: this worktree was made after VS Code started. Its strip, meter and
            presence are live.
          </p>
          {files.length === 0 ? null : (
            <>
              <ul
                className="m-0 grid list-none p-0 ring-1 ring-line ring-inset"
                aria-label="Changed files"
              >
                {files.map((file) => {
                  const mark = marks.find((entry) => entry.path === file.path);
                  return (
                    <li
                      key={file.path}
                      className="flex min-w-0 items-center gap-2.5 border-t border-line px-2.5 py-1.5 first:border-t-0"
                    >
                      <button
                        type="button"
                        title={`Attach and open ${file.path}`}
                        onClick={attach}
                        className="min-w-0 cursor-pointer truncate bg-transparent px-0 py-0.5 text-left font-mono text-small text-fg underline underline-offset-[3px] hover:text-acc focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
                      >
                        {file.path}
                      </button>
                      {mark === undefined ? null : <PresenceMark entry={mark} now={now} />}
                      <span className="flex-1" />
                      <span className="flex-none font-mono text-small text-ok">
                        +{file.additions}
                      </span>
                      <span className="flex-none font-mono text-small text-crit">
                        −{file.deletions}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="m-0 -mt-1.5 text-meta text-faint">Open one to attach and go to it.</p>
            </>
          )}
          <p className="m-0 text-ui leading-[1.45] text-prose">
            Attaching restarts VS Code for about 2 s. Tabs, cursors and unsaved changes come back;{' '}
            <b className="font-semibold text-fg">open terminals close</b>. It opens read-only, like
            every agent’s worktree.
          </p>
          <div className="flex justify-end gap-2">
            <RadixPopover.Close asChild>
              <Button data-cancel="" variant="ghost" size="sm">
                Cancel
              </Button>
            </RadixPopover.Close>
            <Button size="sm" onClick={attach}>
              Attach and restart
            </Button>
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
