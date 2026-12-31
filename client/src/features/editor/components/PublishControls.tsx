import type { UseMutationResult } from '@tanstack/react-query';
import type { ReactElement, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { describeFailure } from '@/lib/failure';
import type { WorktreePublishView, WorktreePushResult } from '@shared/validation/Worktree';

import type { ApiError } from '../../library/api/http';
import { useOpenPullRequest } from '../api/queries';
import type { PublishLine } from '../logic/publish';
import { publishLine, pullTargets } from '../logic/publish';
import type { WorktreeRow } from '../logic/worktrees';
import { LINK_CLASS } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

/*
 * Publishing an owner's worktree from the hub bar (docs/editor.md, "Pushing and opening a pull
 * request"): the git group beside the uncommitted count, which says how many commits are not on
 * GitHub and offers Push, then Open PR… and the pull request's link; the strip under the bar that
 * says why a push was refused; and the Open PR… dialog. The hub never forces a push and refuses
 * the default and protected branches; the words of every refusal are the hub's own.
 */

/** Pushing the branch: the mutation `OpenEditor` runs and this group and the strip under the bar read. */
export type PushBranch = UseMutationResult<WorktreePushResult, ApiError, void>;

const phoneButton = 'max-[760px]:order-5 max-[760px]:flex-1 max-[760px]:basis-0 max-[760px]:py-3';

const PullRequestLink = ({
  publish,
}: {
  readonly publish: WorktreePublishView;
}): ReactElement | null =>
  publish.pullRequest === null ? null : (
    <a
      href={publish.pullRequest.url}
      target="_blank"
      rel="noreferrer noopener"
      className={cx(LINK_CLASS, 'hover:text-acc-2')}
    >
      PR #{publish.pullRequest.number} ↗
    </a>
  );

const statusWords = (publish: WorktreePublishView, status: PublishLine['status']): ReactElement => {
  if (status.kind === 'behind') {
    return (
      <>
        <b className="font-medium text-fg">{status.count}</b> not on GitHub
      </>
    );
  }
  if (status.kind === 'onGithub') {
    return (
      <>
        <span aria-hidden="true" className="text-ok">
          ✓
        </span>{' '}
        On GitHub{publish.pullRequest === null ? ' · no pull request' : null}
      </>
    );
  }
  return <>Nothing new to push</>;
};

/**
 * The hub bar's status and git group for the worktree Commit… acts on: how many files are
 * uncommitted, then (with a GitHub remote) the branch's standing against GitHub, `commit` (the
 * Commit… button) and the one git button the standing offers. The remote's half is set off from the
 * rest by a `line-strong` rule, and the buttons come after the words they act on: Commit…, then
 * Push or Open PR…. On a phone it takes its own line, its buttons as wide as the others, in the
 * bar's flex order.
 */
export const GitGroup = ({
  publish,
  uncommitted,
  push,
  landing,
  commit,
  onOpenPr,
}: {
  /** The branch against GitHub; null for a project with no GitHub repository, which shows the count and Commit… only. */
  readonly publish: WorktreePublishView | null;
  readonly uncommitted: number;
  readonly push: PushBranch;
  /**
   * The group's status line, which takes focus when the button that held it goes away (Push, then
   * Open PR…, are removed once the pull request exists) and is where Open PR…'s dialog returns
   * focus to when its opener is gone: focus never falls to the page body.
   */
  readonly landing: RefObject<HTMLSpanElement | null>;
  /** The Commit… button, which sits between the status and the git button. */
  readonly commit: ReactElement;
  readonly onOpenPr: () => void;
}): ReactElement => {
  const line = publish === null ? null : publishLine(publish, uncommitted);
  const action = line?.action ?? null;
  const hadButton = useRef(action !== null);
  useEffect(() => {
    const hasButton = action !== null;
    // a removed focused element leaves focus on the body; focus inside the dialog stays there
    if (hadButton.current && !hasButton && document.activeElement === document.body) {
      landing.current?.focus();
    }
    hadButton.current = hasButton;
  }, [action, landing]);
  const variant = line?.solid === true ? 'primary' : 'secondary';
  let button: ReactElement | null = null;
  if (publish !== null && action === 'push') {
    button = (
      <Tooltip content={`Pushes ${publish.branch} to GitHub. It is never forced.`}>
        <Button
          variant={push.isPending ? 'primary' : variant}
          size="sm"
          className={phoneButton}
          aria-disabled={push.isPending}
          onClick={() => {
            if (!push.isPending) {
              push.mutate();
            }
          }}
        >
          {push.isPending ? (
            <>
              <Spinner size={12} label="Pushing" />
              Pushing…
            </>
          ) : (
            'Push'
          )}
        </Button>
      </Tooltip>
    );
  } else if (action === 'openPr') {
    button = (
      <Tooltip content="Opens a pull request from this branch on GitHub">
        <Button variant={variant} size="sm" className={phoneButton} onClick={onOpenPr}>
          Open PR…
        </Button>
      </Tooltip>
    );
  }
  return (
    <>
      <span
        ref={landing}
        tabIndex={-1}
        role="status"
        className="inline-flex items-center gap-1.5 text-label leading-normal text-dim outline-none max-[760px]:order-5 max-[760px]:basis-full"
      >
        <span>
          <b className="font-medium text-fg">{uncommitted}</b> uncommitted
        </span>
        {publish === null || line === null ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>
              {statusWords(publish, line.status)}
              {publish.pullRequest === null ? null : (
                <>
                  {' '}
                  · <PullRequestLink publish={publish} />
                </>
              )}
            </span>
          </>
        )}
      </span>
      {commit}
      {button}
    </>
  );
};

/** Why the last push was refused, in the hub's words, under the bar; nothing while it is not. */
export const PushBand = ({ push }: { readonly push: PushBranch }): ReactElement | null => {
  if (!push.isError) {
    return null;
  }
  return (
    <div className="flex flex-none items-center gap-3 border-b border-line-solid bg-rail px-3.5 py-[7px] text-label leading-[1.4] max-[760px]:px-3">
      <span role="alert" className="min-w-0 flex-1 text-crit">
        <span aria-hidden="true">✕ </span>
        {describeFailure(push.error).message}
      </span>
      <Button variant="secondary" size="sm" onClick={() => push.reset()}>
        Dismiss
      </Button>
    </div>
  );
};

/**
 * Open PR…: a title (from the latest commit), the branch it goes into (the worktree's base, or the
 * default branch) and an optional description. A refusal shows in a banner at the top with the
 * fields kept; the fields are this dialog's own draft, so a status read behind it changes nothing
 * typed.
 */
export const OpenPullDialog = ({
  row,
  publish,
  onClose,
}: {
  readonly row: WorktreeRow;
  readonly publish: WorktreePublishView;
  readonly onClose: () => void;
}): ReactElement => {
  const open = useOpenPullRequest(row.worktree.id);
  const [title, setTitle] = useState(publish.latestSubject ?? '');
  const [base, setBase] = useState(publish.baseBranch);
  const [description, setDescription] = useState('');
  const targets = pullTargets(publish.baseBranch, row.worktree.defaultBranch);
  const canSend = title.trim() !== '';
  const send = (): void => {
    if (open.isPending || !canSend) {
      return;
    }
    open.mutate({ title, base, body: description }, { onSuccess: onClose });
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      busy={open.isPending}
      focusFirstField
      title="Open a pull request"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={open.isPending}>
            Cancel
          </Button>
          <Button aria-disabled={open.isPending || !canSend} onClick={send}>
            {open.isPending ? 'Opening…' : 'Open PR'}
          </Button>
        </>
      }
    >
      {open.isError ? (
        <Banner tone="warn" role="alert">
          {describeFailure(open.error).message}
        </Banner>
      ) : null}
      <Field label="Title">
        {(id) => (
          <>
            <TextInput
              id={id}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  send();
                }
              }}
            />
            {publish.latestSubject === null ? null : (
              <span className="text-small text-dim">From your latest commit</span>
            )}
          </>
        )}
      </Field>
      <Field label="Into">
        {(id) => (
          <Select
            id={id}
            value={base}
            onValueChange={setBase}
            busy={open.isPending}
            options={targets.map((branch) => ({ value: branch, label: branch }))}
          />
        )}
      </Field>
      <Field label="Description">
        {(id) => (
          <TextArea
            id={id}
            prose
            minHeight={70}
            maxHeight={240}
            placeholder="Optional. What changed and why"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
};
