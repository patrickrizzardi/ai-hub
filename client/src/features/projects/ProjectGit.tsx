import type { ReactElement } from 'react';
import { useState } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Switch } from '@/components/ui/Switch';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import type { GitApprovalKey, MergeApproval } from '@shared/validation/Project';
import { gitApprovalKeys } from '@shared/validation/Project';
import type { WorktreeView } from '@shared/validation/Worktree';

import { ProjectPullList } from '../pulls/list/ProjectPullList';
import { useKeptWorktrees, useSaveGitApprovals } from '../library/api/queries';
import type { Project } from '../library/api/types';

/*
 * A project's Git section: its pull requests; which of its agents' git actions wait for the owner
 * in the Inbox, one switch per action, each saved the moment it is flipped (PUT
 * /projects/:id/git-approvals, the answered row swapped in everywhere); and the worktrees the hub
 * kept because they hold work that is not kept anywhere else.
 */

const switchText: Record<
  Exclude<GitApprovalKey, 'merge'>,
  { label: string; description: string }
> = {
  push: {
    label: 'Ask before a push',
    description:
      'git_push of an agent’s own branch. Agents never push to the default branch: work reaches it through a merge.',
  },
  prCreate: {
    label: 'Ask before opening a pull request',
    description: 'pr_create.',
  },
  issueCreate: {
    label: 'Ask before opening an issue',
    description: 'issue_create.',
  },
  worktreeRemove: {
    label: 'Ask before removing a worktree that holds unsaved work',
    description:
      'Its uncommitted changes and unpushed commits would be thrown away. A clean, fully pushed worktree is removed at once.',
  },
  workflowDispatch: {
    label: 'Ask before starting a workflow run',
    description: 'workflow_dispatch: a run can be a deploy.',
  },
};

const mergeChoices: ReadonlyArray<{
  readonly value: MergeApproval;
  readonly label: string;
  readonly note: string;
}> = [
  { value: 'always', label: 'Always ask me', note: 'Every merge waits for your approval.' },
  {
    value: 'gated',
    label: 'Ask only for one-way doors',
    note: 'A merge the hub judges a two-way door, with its checks and proof passing, goes through. One-way doors, and every merge in a project not yet ready for this, wait for you.',
  },
  { value: 'never', label: 'Never ask me', note: 'Every merge runs at once.' },
];

/** The confirmation "Never ask me" goes through: it saves only on confirm, Cancel keeps the setting. */
const NeverAskDialog = ({
  open,
  onOpenChange,
  pending,
  error,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onConfirm: () => void;
}): ReactElement => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title="Merge every PR without asking you?"
    busy={pending}
    footer={
      <>
        {error === null ? null : (
          <span role="alert" className="mr-auto text-small text-crit">
            Not saved: {error}
          </span>
        )}
        <Button variant="secondary" disabled={pending} onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button variant="danger" disabled={pending} onClick={onConfirm}>
          Never ask me
        </Button>
      </>
    }
  >
    <div className="grid gap-3 text-ui leading-normal">
      <p className="m-0">
        With this on, the hub merges every pull request in this project as soon as its checks pass.
        It never asks you, not even for one-way doors.
      </p>
      <p className="m-0">
        A two-way door is a change that is easy to undo: if it turns out wrong, reverting the pull
        request puts everything back.
      </p>
      <p className="m-0">
        A one-way door is a change that is hard or impossible to undo once it merges: database
        migrations, money and payment code, sign-in and permissions, infrastructure and CI, secrets,
        deletions, and anything that publishes a release.
      </p>
      <p className="m-0">
        &quot;Ask only for one-way doors&quot; already merges two-way doors for you, and asks you
        only about one-way doors. Choose this only if you never want to be asked, even about those.
      </p>
    </div>
  </Dialog>
);

/**
 * When a merge into the base branch (pr_merge, and git_merge in a project with no GitHub
 * repository) asks the owner: three choices, each saved the moment it is picked, except Never ask
 * me, which asks for a confirmation first.
 */
const MergeApprovalChoice = ({ project }: { readonly project: Project }): ReactElement => {
  const save = useSaveGitApprovals();
  const [confirming, setConfirming] = useState(false);
  const current = project.gitApprovals.merge;
  return (
    <li className="grid gap-2 px-3.5 py-2.5">
      <span className="grid gap-0.5">
        <b className="text-row leading-[1.3] font-medium">Merging into the base branch</b>
        <span className="text-small leading-[1.4] text-dim">
          pr_merge, and git_merge in a project with no GitHub repository: this is how work reaches
          the default branch. A git_merge has no verdict for the hub to judge, so it asks unless you
          pick Never ask me.
        </span>
      </span>
      <SegmentedControl
        look="rows"
        aria-label="When a merge into the base branch asks you"
        value={current}
        busy={save.isPending}
        onValueChange={(merge) => {
          if (merge === current) {
            return;
          }
          if (merge === 'never') {
            save.reset();
            setConfirming(true);
          } else {
            save.mutate({ projectId: project.id, patch: { merge } });
          }
        }}
        segments={mergeChoices.map((choice) => ({
          value: choice.value,
          label: (
            <>
              <span className={cx('text-row font-medium', choice.value === 'never' && 'text-crit')}>
                {choice.label}
              </span>
              <span className="text-small text-dim">{choice.note}</span>
            </>
          ),
        }))}
      />
      {save.isError && !confirming ? (
        <p role="alert" className="m-0 text-small leading-[1.4] text-crit">
          Not saved: {describeFailure(save.error).message}
        </p>
      ) : null}
      <NeverAskDialog
        open={confirming}
        onOpenChange={setConfirming}
        pending={save.isPending}
        error={save.isError ? describeFailure(save.error).message : null}
        onConfirm={() => {
          save.mutate(
            { projectId: project.id, patch: { merge: 'never' } },
            {
              onSuccess: () => {
                setConfirming(false);
              },
            },
          );
        }}
      />
    </li>
  );
};

/** One action's switch, saved on its own so two flipped at once each show their own state. */
const ApprovalSwitch = ({
  project,
  name,
}: {
  readonly project: Project;
  readonly name: Exclude<GitApprovalKey, 'merge'>;
}): ReactElement => {
  const save = useSaveGitApprovals();
  const { label, description } = switchText[name];
  return (
    <li className="px-1.5 py-1">
      <Switch
        checked={project.gitApprovals[name]}
        waiting={save.isPending}
        onCheckedChange={(next) => {
          save.mutate({ projectId: project.id, patch: { [name]: next } });
        }}
        label={label}
        description={description}
        figure={project.gitApprovals[name] ? 'Waits' : 'At once'}
      />
      {save.isError ? (
        <p role="alert" className="m-0 px-2.5 pb-2 pl-[50px] text-small leading-[1.4] text-crit">
          Not saved: {describeFailure(save.error).message}
        </p>
      ) : null}
    </li>
  );
};

/** Where the kept worktree's pull request lives, when the project is on GitHub and it has one. */
const pullHref = (project: Project, worktree: WorktreeView): string | null =>
  project.githubUrl === null || worktree.prNumber === null
    ? null
    : `${project.githubUrl}/pull/${worktree.prNumber}`;

const KeptWorktrees = ({ project }: { readonly project: Project }): ReactElement => {
  const kept = useKeptWorktrees();
  if (kept.data === undefined) {
    return kept.isError ? (
      <p role="alert" className="m-0 text-ui text-crit">
        The kept worktrees could not be loaded: {kept.error.message}
      </p>
    ) : (
      <Spinner label="Loading the kept worktrees" />
    );
  }
  const own = kept.data.filter((worktree) => worktree.projectId === project.id);
  if (own.length === 0) {
    return (
      <p className="m-0 rounded-control bg-panel px-3.5 py-3 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
        None. A worktree the hub would have removed, but kept because it holds unsaved work, shows
        here.
      </p>
    );
  }
  return (
    <ul
      aria-label={`Worktrees kept in ${project.name}`}
      className="m-0 list-none divide-y divide-line overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
    >
      {own.map((worktree) => {
        const href = pullHref(project, worktree);
        return (
          <li key={worktree.id} className="grid gap-1 px-3.5 py-2.5">
            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <b className="font-mono text-row leading-[1.3] font-medium [overflow-wrap:anywhere]">
                {worktree.branch}
              </b>
              <span className="text-small text-dim">from {worktree.baseBranch}</span>
              {href === null ? null : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-label font-medium text-acc no-underline hover:text-acc-2"
                >
                  Pull request #{worktree.prNumber}
                </a>
              )}
            </span>
            <span className="text-small leading-[1.4] text-dim">{worktree.attention}</span>
          </li>
        );
      })}
    </ul>
  );
};

/** The Git section of one project. */
export const ProjectGit = ({ project }: { readonly project: Project }): ReactElement => (
  <div data-focus-landing tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
    <div className="mx-auto flex w-full max-w-[900px] flex-col gap-7 px-7 pt-6 pb-14 max-sm:px-4 max-sm:pt-4 max-sm:pb-10">
      <ProjectPullList project={project} />
      <section aria-labelledby="g-approvals" className="flex flex-col gap-3.5">
        <ZoneHeader
          id="g-approvals"
          tone="sealed"
          icon="lock"
          title="Git approvals"
          description={`Which git actions of ${project.name}’s agents wait for you in the Inbox. Each is saved as you flip it; agents cannot change these.`}
        />
        <ul className="m-0 list-none overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset">
          {gitApprovalKeys.map((name) =>
            name === 'merge' ? (
              <MergeApprovalChoice key={name} project={project} />
            ) : (
              <ApprovalSwitch key={name} project={project} name={name} />
            ),
          )}
        </ul>
        <p className="m-0 text-small leading-[1.45] text-dim">
          Two always wait for you, whatever these say: the first push in a project whose GitHub
          repository is still empty, which publishes {project.name}’s default branch there, and
          attaching a GitHub repository to a project that has none.
        </p>
      </section>
      <section aria-labelledby="g-kept" className="flex flex-col gap-3.5">
        <ZoneHeader
          id="g-kept"
          tone="sealed"
          icon="warn"
          title="Kept worktrees"
          description="Worktrees the hub would have removed (their pull request merged, their session retired) but kept, because they hold uncommitted or unpushed work. Each says what holds it."
        />
        <KeptWorktrees project={project} />
      </section>
    </div>
  </div>
);
