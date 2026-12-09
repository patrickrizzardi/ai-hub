import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { Switch } from '@/components/ui/Switch';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { describeFailure } from '@/lib/failure';
import type { GitApprovalKey } from '@shared/validation/Project';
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

const switchText: Record<GitApprovalKey, { label: string; description: string }> = {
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
  merge: {
    label: 'Ask before a merge into the base branch',
    description:
      'pr_merge, and git_merge in a project with no GitHub repository: this is how work reaches the default branch.',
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

/** One action's switch, saved on its own so two flipped at once each show their own state. */
const ApprovalSwitch = ({
  project,
  name,
}: {
  readonly project: Project;
  readonly name: GitApprovalKey;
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
          {gitApprovalKeys.map((name) => (
            <ApprovalSwitch key={name} project={project} name={name} />
          ))}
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
