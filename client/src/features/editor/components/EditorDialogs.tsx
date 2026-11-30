import type { ReactElement, ReactNode } from 'react';
import { Fragment, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';
import { describeFailure } from '@/lib/failure';
import type { WorktreeChangesView } from '@shared/validation/Worktree';

import { lossOf, useCommitChanges, useDiscardChanges, useRemoveWorktree } from '../api/queries';
import type { WorktreeRow } from '../logic/worktrees';
import { plural, worktreeOf } from '../logic/worktrees';
import { ChangedFiles } from './ChangedFiles';

/*
 * The Editor's dialogs, each the project's Dialog atom: the close prompt (what to do with
 * uncommitted files before the editor closes), its second ask before a discard, the commit, and
 * the removal of a worktree of the owner's own.
 * Nothing is committed or thrown away on its own: each is a button the owner presses, and each
 * acts on exactly the files the dialog lists (the hub refuses, and the list is read again, when
 * they moved since).
 */

const refusal = (error: unknown): ReactNode => (
  <span role="alert" className="text-small leading-[1.4] text-crit">
    {describeFailure(error).message}
  </span>
);

// on a phone the action row stacks, the way forward first
const stacked = 'max-[520px]:basis-full';

/**
 * Close editor with uncommitted files: Commit…, Keep for later or Discard…, and the discard's
 * second ask, which in a running agent's worktree says some files may be its work in progress.
 * Escape or Close on the second ask goes back to the first.
 */
export const ClosePrompt = ({
  row,
  changes,
  onStay,
  onCommit,
  onKeep,
  onDiscarded,
}: {
  readonly row: WorktreeRow;
  readonly changes: WorktreeChangesView;
  readonly onStay: () => void;
  readonly onCommit: () => void;
  readonly onKeep: () => void;
  readonly onDiscarded: () => void;
}): ReactElement => {
  const [stage, setStage] = useState<'leave' | 'discard'>('leave');
  const discard = useDiscardChanges(row.worktree.id);
  const forward = useRef<HTMLButtonElement>(null);
  const count = plural(changes.files.length, 'file');
  const { branch } = row.worktree;
  const saved = row.mine
    ? `Your edits are saved on disk in ${branch}.`
    : `These changes are saved on disk in ${row.who ?? 'its agent'}’s worktree (${branch}).`;
  const leaving = stage === 'leave';
  // each ask opens on its way forward, as the first did, since the button pressed is gone
  useEffect(() => {
    forward.current?.focus();
  }, [stage]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          if (leaving) {
            onStay();
          } else {
            discard.reset();
            setStage('leave');
          }
        }
      }}
      busy={discard.isPending}
      focusOn={() => forward.current}
      title={leaving ? `${count} changed, not committed` : `Discard ${count}?`}
      description={
        leaving
          ? `${saved} Choose what happens to them; closing never commits or discards on its own.`
          : `This throws away these changes in ${worktreeOf(row)}. It cannot be undone.`
      }
      footer={
        leaving ? (
          // keyed per ask, so each ask gets buttons of its own and none fades from the other's colours
          <Fragment key="leave">
            <Button
              variant="danger"
              className={`${stacked} max-[520px]:order-3`}
              onClick={() => setStage('discard')}
            >
              Discard…
            </Button>
            <span className="flex-1 max-[520px]:hidden" />
            <Button
              variant="secondary"
              className={`${stacked} max-[520px]:order-2`}
              onClick={onKeep}
            >
              Keep for later
            </Button>
            <Button ref={forward} className={`${stacked} max-[520px]:order-1`} onClick={onCommit}>
              Commit…
            </Button>
          </Fragment>
        ) : (
          <Fragment key="discard">
            <Button
              ref={forward}
              variant="secondary"
              className={`${stacked} max-[520px]:order-1`}
              onClick={() => {
                discard.reset();
                setStage('leave');
              }}
            >
              Back
            </Button>
            <Button
              variant="danger"
              className={`${stacked} max-[520px]:order-3`}
              aria-disabled={discard.isPending}
              onClick={() => {
                if (!discard.isPending) {
                  discard.mutate(changes.token, { onSuccess: onDiscarded });
                }
              }}
            >
              {discard.isPending ? 'Discarding…' : `Discard ${count}`}
            </Button>
          </Fragment>
        )
      }
      notice={discard.isError ? refusal(discard.error) : undefined}
    >
      <ChangedFiles files={changes.files} />
      {!leaving && row.running ? (
        <p className="m-0 text-ui leading-[1.45] text-warn">
          {row.who ?? 'Its agent'} is still running in this worktree, so some of these changes may
          be its work in progress.
        </p>
      ) : null}
    </Dialog>
  );
};

/**
 * Commit…: a message, and every file the list shows, committed on the worktree's branch as the
 * owner through the hub's own git (the editor cannot write the repository). Push is in the hub bar.
 */
export const CommitDialog = ({
  row,
  changes,
  onClose,
  onCommitted,
}: {
  readonly row: WorktreeRow;
  readonly changes: WorktreeChangesView;
  readonly onClose: () => void;
  readonly onCommitted: () => void;
}): ReactElement => {
  const [message, setMessage] = useState('');
  const commit = useCommitChanges(row.worktree.id);
  const count = plural(changes.files.length, 'file');
  const send = (): void => {
    if (!commit.isPending && message.trim() !== '' && changes.files.length > 0) {
      commit.mutate(
        { message, paths: changes.files.map((file) => file.path) },
        { onSuccess: onCommitted },
      );
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      busy={commit.isPending}
      focusFirstField
      title={`Commit ${count}`}
      description={`On ${row.worktree.branch}, as you, through the hub. The editor itself cannot write to git; Push is in the bar above once it is committed.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={commit.isPending}>
            Cancel
          </Button>
          <Button
            aria-disabled={commit.isPending || message.trim() === '' || changes.files.length === 0}
            onClick={send}
          >
            {commit.isPending ? 'Committing…' : `Commit ${count}`}
          </Button>
        </>
      }
      notice={commit.isError ? refusal(commit.error) : undefined}
    >
      <ChangedFiles files={changes.files} />
      <Field label="Commit message">
        {(id) => (
          <TextArea
            id={id}
            prose
            minHeight={72}
            maxHeight={240}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                send();
              }
            }}
          />
        )}
      </Field>
    </Dialog>
  );
};

/**
 * Remove… on a worktree of the owner's own: its folder and its local branch go, its editor stopped
 * first. The first ask removes it only if that loses nothing; one holding work kept nowhere else is
 * refused with what it holds, and the second ask names that work and sends the hub's token back,
 * so only exactly that work is thrown away (the hub refuses again if it changed meanwhile).
 */
export const RemoveDialog = ({
  row,
  onClose,
  onRemoved,
}: {
  readonly row: WorktreeRow;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
}): ReactElement => {
  const remove = useRemoveWorktree();
  const [loss, setLoss] = useState<{ token: string; lost: string } | null>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const { branch } = row.worktree;
  useEffect(() => {
    forward.current?.focus();
  }, [loss]);
  let label = loss === null ? 'Remove' : 'Remove and lose it';
  if (remove.isPending) {
    label = 'Removing…';
  }
  const send = (): void => {
    if (remove.isPending) {
      return;
    }
    remove.mutate(
      { worktreeId: row.worktree.id, lossToken: loss?.token ?? null },
      {
        onSuccess: onRemoved,
        onError: (error) => {
          const found = lossOf(error);
          if (found !== null) {
            remove.reset();
            setLoss(found);
          }
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      busy={remove.isPending}
      focusOn={() => forward.current}
      title={loss === null ? `Remove your worktree on ${branch}?` : `Lose the work on ${branch}?`}
      description={
        loss === null
          ? `Its folder and its local branch ${branch} go, and the editor on it stops.`
          : `It holds ${loss.lost}.`
      }
      footer={
        <>
          <Button
            ref={loss === null ? undefined : forward}
            variant="secondary"
            className={`${stacked} max-[520px]:order-1`}
            onClick={onClose}
            disabled={remove.isPending}
          >
            Cancel
          </Button>
          <Button
            ref={loss === null ? forward : undefined}
            variant="danger"
            className={`${stacked} max-[520px]:order-2`}
            aria-disabled={remove.isPending}
            onClick={send}
          >
            {label}
          </Button>
        </>
      }
      notice={remove.isError ? refusal(remove.error) : undefined}
    >
      <p className="m-0 text-ui leading-[1.45] text-dim">
        {loss === null
          ? 'If it holds anything not kept elsewhere, the hub says what before anything goes.'
          : 'Removing it throws that away for good. Unless you pushed it, nothing keeps that work elsewhere, so to keep it, cancel: the worktree stays until you remove it.'}
      </p>
    </Dialog>
  );
};
