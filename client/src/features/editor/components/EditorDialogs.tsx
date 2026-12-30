import { plural } from '@/lib/words';
import type { ReactElement, ReactNode } from 'react';
import { Fragment, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { TextArea } from '@/components/ui/TextArea';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';
import type { WorktreeChangesView } from '@shared/validation/Worktree';

import {
  lossOf,
  useCommitChanges,
  useDiscardChanges,
  useRemoveWorktree,
  useWorktreeChanges,
} from '../api/queries';
import type { WorktreeRow } from '../logic/worktrees';
import { worktreeOf } from '../logic/worktrees';
import { ChangedFiles } from './ChangedFiles';

/*
 * The Editor's dialogs, each the project's Dialog atom: the close prompt (what to do with
 * uncommitted files before the editor closes), its second ask before a discard, the commit, and
 * the removal of a worktree of the owner's own that holds unsaved work.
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
 * What removing your worktree throws away, when the hub refused to remove it for holding work kept
 * nowhere else (`lossOf`): the hub's own words for it and the uncommitted files, with the token that
 * pins a removal to exactly this work. Press Remove worktree and its work and the hub removes it only
 * while the work is still that; if it moved, the dialog shows the new list and says so, and deletes
 * nothing. The hub says how many commits are not on GitHub but not what they say, so the list holds
 * their count only. Focus starts on Cancel.
 */
export const RemoveDialog = ({
  row,
  loss,
  onClose,
  onRemoved,
}: {
  readonly row: WorktreeRow;
  readonly loss: { readonly token: string; readonly lost: string };
  readonly onClose: () => void;
  readonly onRemoved: () => void;
}): ReactElement => {
  const remove = useRemoveWorktree();
  const changes = useWorktreeChanges(row.worktree.id, undefined);
  const [held, setHeld] = useState(loss);
  const [moved, setMoved] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const { branch } = row.worktree;
  const send = (): void => {
    if (remove.isPending) {
      return;
    }
    remove.mutate(
      { worktreeId: row.worktree.id, lossToken: held.token },
      {
        onSuccess: onRemoved,
        onError: (error) => {
          const found = lossOf(error);
          if (found !== null) {
            // the work changed while the owner decided: show it again, with its own token
            remove.reset();
            setHeld(found);
            setMoved(true);
            inBackground(changes.refetch());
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
      focusOn={() => cancel.current}
      alert
      size="narrow"
      title={`Remove your worktree ${branch}?`}
      footer={
        <>
          <Button
            ref={cancel}
            variant="ghost"
            size="sm"
            className={`${stacked} max-[520px]:order-1`}
            onClick={onClose}
            disabled={remove.isPending}
          >
            Cancel
          </Button>
          <Button
            variant="danger-solid"
            size="sm"
            className={`${stacked} text-on-crit max-[520px]:order-2`}
            aria-disabled={remove.isPending}
            onClick={send}
          >
            {remove.isPending ? 'Removing…' : 'Remove worktree and its work'}
          </Button>
        </>
      }
    >
      <div className="grid gap-1.5 rounded-control bg-crit-wash px-3 py-2.5 ring-1 ring-crit-edge ring-inset">
        <b className="text-ui leading-[1.4] font-semibold">
          This work is kept nowhere else and is deleted for good:
        </b>
        <p className="m-0 text-small leading-[1.4] text-dim">{held.lost}</p>
        {changes.data === undefined || changes.data.files.length === 0 ? null : (
          <ul
            aria-label="Uncommitted files"
            className="m-0 grid list-none gap-0.5 p-0 font-mono text-small leading-[1.4]"
          >
            {changes.data.files.map((file) => (
              <li key={file.path} className="[overflow-wrap:anywhere]">
                {file.path}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="m-0 text-ui leading-[1.45] text-prose">
        The folder and its local branch go too. If VS Code is open it restarts first (about 2 s;
        open terminals close), so no save can land after the check for unsaved work. This cannot be
        undone.
      </p>
      {moved || remove.isError ? (
        <span role="alert" className="flex gap-2 text-label leading-[1.4] text-crit">
          <span aria-hidden="true" className="font-bold">
            ✕
          </span>
          <span>
            {moved
              ? 'The hub could not remove it: the worktree changed while you were deciding. Nothing was deleted. Read the list again, then remove.'
              : `The hub could not remove it: ${describeFailure(remove.error).message} Nothing was deleted.`}
          </span>
        </span>
      ) : null}
    </Dialog>
  );
};
