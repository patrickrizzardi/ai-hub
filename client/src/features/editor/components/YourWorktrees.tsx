import * as RadixPopover from '@radix-ui/react-popover';
import type { UseMutationResult } from '@tanstack/react-query';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';
import type { WorktreeView } from '@shared/validation/Worktree';

import type { ApiError } from '../../library/api/http';
import { usePublishStatus, useWorktreeChanges } from '../api/queries';
import { createFailureText } from '../logic/createFailure';
import type { WorktreeRow } from '../logic/worktrees';
import { plural } from '../logic/worktrees';
import { PopoverCaret } from './PopoverCaret';

/** Making a worktree of the owner's: the base it starts from (null: the default branch). */
export type CreateOwn = UseMutationResult<WorktreeView, ApiError, string | null>;

/** "2 uncommitted · 1 commit not on GitHub" for one worktree of yours; the GitHub half only with a remote. */
const RowCounts = ({ row }: { readonly row: WorktreeRow }): ReactElement => {
  const changes = useWorktreeChanges(row.worktree.id, undefined);
  const publish = usePublishStatus(row.worktree.id, true, false);
  const uncommitted = changes.data === undefined ? '…' : `${changes.data.files.length} uncommitted`;
  const ahead =
    publish.data?.github === true
      ? ` · ${plural(publish.data.unpushed, 'commit')} not on GitHub`
      : '';
  return (
    <span className="text-small leading-normal text-dim">
      {uncommitted}
      {ahead}
    </span>
  );
};

const radioDot = (picked: boolean): string =>
  cx(
    'mt-[3px] size-3.5 flex-none rounded-round',
    picked ? 'border-[4px] border-acc' : 'border-[1.5px] border-control-edge',
  );

/**
 * Your worktrees (ui-standards "Editor"): the popover that replaces the old worktree picker. A radio
 * row per worktree of yours (branch, base, uncommitted and not-on-GitHub counts) that picks the one
 * Commit… and Push act on, a ghost Remove… on each, "+ New worktree from <default>", and "From
 * another branch". A new worktree restarts VS Code to add it, opens editable and becomes the picked
 * one; the caller does that on success. A refused creation shows the hub's reason inline and keeps
 * the typed branch. The trigger it hangs under is `children`.
 */
export const YourWorktrees = ({
  own,
  pickedId,
  defaultBranch,
  create,
  open,
  onOpenChange,
  onPick,
  onCreate,
  onRemove,
  children,
}: {
  /** The worktrees of yours, newest first. */
  readonly own: ReadonlyArray<WorktreeRow>;
  readonly pickedId: number | null;
  /** The project's default branch, for the button's words; null when the hub does not know it. */
  readonly defaultBranch: string | null;
  readonly create: CreateOwn;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (worktreeId: number) => void;
  /** Makes one from `base`; null is the default branch. */
  readonly onCreate: (base: string | null) => void;
  readonly onRemove: (row: WorktreeRow) => void;
  readonly children: ReactNode;
}): ReactElement => {
  const [typed, setTyped] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const base = typed.trim();
  const creating = create.isPending;
  const arrows = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const radios = [...(list.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    const at = radios.findIndex((radio) => radio === document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    radios[(at + step + radios.length) % radios.length]?.focus();
  };
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Anchor asChild>{children}</RadixPopover.Anchor>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-labelledby="your-worktrees-title"
          className="relative z-30 grid max-h-[calc(100dvh-100px)] w-[500px] max-w-[calc(100vw-24px)] gap-3 overflow-auto rounded-control bg-surface-2 p-4 text-left shadow-[0_12px_32px_rgb(0_0_0/0.55)] ring-1 ring-line-strong"
        >
          <PopoverCaret fromRight={8} />
          <div className="flex items-baseline gap-3">
            <h4 id="your-worktrees-title" className="m-0 text-[15px] leading-[1.35] font-semibold">
              Your worktrees
            </h4>
            <span className="flex-1" />
            <span className="text-meta text-placeholder">
              Commit… and Push act on the one picked
            </span>
          </div>
          <div
            ref={list}
            role="radiogroup"
            aria-label="Your worktrees"
            onKeyDown={arrows}
            className="-mx-1 overflow-hidden rounded-control ring-1 ring-line ring-inset"
          >
            {own.map((row) => {
              const picked = row.worktree.id === pickedId;
              return (
                <div
                  key={row.worktree.id}
                  role="radio"
                  aria-checked={picked}
                  tabIndex={picked || (pickedId === null && row === own[0]) ? 0 : -1}
                  onClick={() => onPick(row.worktree.id)}
                  onKeyDown={(event) => {
                    if (
                      event.target === event.currentTarget &&
                      (event.key === ' ' || event.key === 'Enter')
                    ) {
                      event.preventDefault();
                      onPick(row.worktree.id);
                    }
                  }}
                  className={cx(
                    'grid cursor-pointer grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 border-b border-line px-3 py-2.5 last:border-b-0',
                    'hover:bg-hover focus-visible:bg-hover focus-visible:outline-none',
                    picked && 'bg-hover shadow-[inset_2px_0_var(--color-acc)]',
                  )}
                >
                  <span aria-hidden="true" className={radioDot(picked)} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <b className="truncate font-mono text-label leading-normal font-semibold">
                        {row.worktree.branch}
                      </b>
                      <span className="flex-none text-meta text-placeholder">
                        from {row.worktree.baseBranch}
                      </span>
                      {picked ? (
                        <span className="flex-none text-meta text-acc">✓ picked</span>
                      ) : null}
                    </span>
                    <RowCounts row={row} />
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${row.worktree.branch}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenChange(false);
                      onRemove(row);
                    }}
                    className="px-2 py-1 text-small"
                  >
                    Remove…
                  </Button>
                </div>
              );
            })}
          </div>
          <div className="grid gap-2">
            <span className="text-small font-medium text-dim">New worktree</span>
            <div>
              <Button
                variant="secondary"
                size="sm"
                aria-disabled={creating}
                onClick={() => {
                  if (!creating) {
                    onCreate(null);
                  }
                }}
              >
                + New worktree from {defaultBranch ?? 'the default branch'}
              </Button>
            </div>
          </div>
          <form
            className="grid gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!creating && base !== '') {
                onCreate(base);
              }
            }}
          >
            <label htmlFor="your-worktrees-base" className="text-small font-medium text-dim">
              From another branch
            </label>
            <div className="flex gap-2">
              <TextInput
                id="your-worktrees-base"
                value={typed}
                disabled={creating}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={create.isError}
                onChange={(event) => setTyped(event.target.value)}
                className="min-w-0 flex-1 font-mono text-label"
              />
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={creating || base === ''}
              >
                {creating ? 'Making…' : 'Create'}
              </Button>
            </div>
            {create.isError ? (
              <p role="alert" className="m-0 flex gap-2 text-label leading-[1.4] text-crit">
                <span aria-hidden="true" className="font-bold">
                  ✕
                </span>
                <span>
                  {createFailureText(create.error).replace(/\.?$/, '.')} Nothing was made.
                </span>
              </p>
            ) : null}
          </form>
          <p className="m-0 border-t border-line pt-2.5 text-small leading-[1.45] text-placeholder">
            Creating one restarts VS Code to add it (about 2 s; open terminals close). It opens
            editable, and becomes the one picked.
          </p>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
