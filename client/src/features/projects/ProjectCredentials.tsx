import type { FormEvent, ReactElement } from 'react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import * as v from 'valibot';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import type { SaveStatus } from '@/components/ui/SaveState';
import { SaveState } from '@/components/ui/SaveState';
import type { Segment } from '@/components/ui/SegmentedControl';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { TextInput } from '@/components/ui/TextInput';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { useNow } from '@/lib/clock';
import { describeFailure } from '@/lib/failure';
import type { AccountView } from '@shared/validation/Account';
import { ProjectGithubSchema } from '@shared/validation/Project';
import type { SecretView } from '@shared/validation/Secret';

import { useAttachProjectGithub, useProjects } from '../library/api/queries';
import { AttachDialog } from '../services/components/AttachDialog';
import { ProjectServices } from '../services/components/ProjectServices';
import type { Project } from '../library/api/types';
import { useAccounts, useAssignProjectAccount, useSecrets } from '../secrets/api/queries';
import { FieldError } from '../secrets/components/dialogParts';
import { useServiceVariables } from '../services/api/attachments';
import { OneProjectSecrets, ServiceVariablesFailed } from '../secrets/components/ProjectSecrets';
import { RecentChanges } from '../secrets/components/RecentChanges';
import type { OpenDialog } from '../secrets/components/SecretDialogs';
import { SecretDialogs } from '../secrets/components/SecretDialogs';
import { TestStatus } from '../secrets/components/TestStatus';
import { defaultAccount, tokenProblem } from '../secrets/logic/accounts';
import { expiryFlag, expiryText } from '../secrets/logic/expiry';
import { lastUsedLabel, listNames } from '../secrets/logic/format';
import { listedRows } from '../secrets/logic/listedRows';
import { shortPlace } from './ProjectRail';

/*
 * A project's Credentials section: what it runs on and what its sessions are given. The Claude
 * account is picked here as cards (follow the default, or pin one account) and saved at once with
 * PUT /projects/:id/account; the services it attaches (databases and caches the hub runs for it)
 * are listed and attached above its secrets; the project's secrets are added, imported and edited
 * with the same dialogs as Settings › Secrets, which holds every project's.
 */

const settingsLink = 'text-acc no-underline hover:text-acc-2';

/** What a card under the account choice says about the account it picks. */
const accountNote = (
  account: AccountView,
  project: Project,
  projects: ReadonlyArray<Project>,
  now: number,
): string => {
  if (account.token === null) {
    return 'Has no token yet: sessions on it fail until one is added in Settings › Secrets.';
  }
  if (tokenProblem(account) === 'refused') {
    return 'Its last Test was refused: sessions on it fail until the token is replaced in Settings › Secrets.';
  }
  if (project.accountId === account.id) {
    return 'Pinned: stays on it even if the default changes.';
  }
  const others = projects.filter(
    (other) => other.id !== project.id && account.projectIds.includes(other.id),
  );
  const also =
    others.length === 0 ? '' : `Also runs ${listNames(others.map((other) => other.name))}. `;
  return `${also}Last used ${lastUsedLabel(account.token.lastUsedAt, now)}.`;
};

/** The account choice: the default, or one account pinned. */
const AccountChoice = ({
  project,
  projects,
  accounts,
}: {
  readonly project: Project;
  readonly projects: ReadonlyArray<Project>;
  readonly accounts: ReadonlyArray<AccountView>;
}): ReactElement => {
  const now = useNow();
  const assign = useAssignProjectAccount();
  const fallback = defaultAccount(accounts);
  const segments: Array<Segment<string>> = [
    {
      value: 'default',
      title: 'Use the default',
      label: (
        <>
          <span className="text-small leading-[1.4] text-dim">
            {fallback === null
              ? 'There is no account yet.'
              : `${fallback.name} now. Follows the default if it changes.`}
          </span>
          {fallback !== null && tokenProblem(fallback) !== null ? (
            <span className="flex items-center gap-1.5 text-small leading-[1.4] text-warn">
              <Icon name="warn" size={12} />
              {tokenProblem(fallback) === 'noToken'
                ? `${fallback.name} has no token: sessions that follow the default fail until one is added in Settings › Secrets.`
                : `${fallback.name}’s last Test was refused: sessions that follow the default fail until its token is replaced in Settings › Secrets.`}
            </span>
          ) : null}
        </>
      ),
    },
    ...accounts.map((account) => ({
      value: String(account.id),
      title: (
        <>
          {account.name}
          {account.token === null ? (
            <Badge tone="warn" size="sm">
              No token
            </Badge>
          ) : null}
        </>
      ),
      label: (
        <>
          <span className="text-small leading-[1.4] text-dim">
            {accountNote(account, project, projects, now)}
          </span>
        </>
      ),
    })),
  ];
  let status: SaveStatus | null = null;
  if (assign.isPending) {
    status = 'saving';
  } else if (assign.isError) {
    status = 'error';
  } else if (assign.isSuccess) {
    status = 'saved';
  }
  return (
    <div role="group" aria-labelledby="c-acct" className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 id="c-acct" className="m-0 text-ui leading-[1.3] font-medium text-dim">
          Claude account
        </h3>
        <span className="flex-1" />
        {status === null ? null : (
          <SaveState
            status={status}
            {...(assign.error === null ? {} : { detail: describeFailure(assign.error).message })}
          />
        )}
      </div>
      <SegmentedControl
        look="cards"
        // each choice is saved the moment it is made, so the arrow keys only move focus
        activation="manual"
        aria-label={`The Claude account ${project.name} runs on`}
        segments={segments}
        value={project.accountId === null ? 'default' : String(project.accountId)}
        onValueChange={(value) => {
          // the card already chosen is not a change: no write, and no "Saved" for nothing
          if (value === (project.accountId === null ? 'default' : String(project.accountId))) {
            return;
          }
          assign.mutate({
            projectId: project.id,
            accountId: value === 'default' ? null : Number(value),
          });
        }}
      />
      <p className="m-0 text-small leading-[1.45] text-dim">
        {project.name} sessions run on the account picked here, except one pinned to another account
        from its own header: it keeps its pin. A choice applies from each session’s next turn, and a
        turn running now finishes on the account it started on. Accounts are added and tested in{' '}
        <Link to="/settings/secrets" className={settingsLink}>
          Settings › Secrets
        </Link>
        .
      </p>
    </div>
  );
};

/**
 * A local project's way onto GitHub: the owner names a repository and the hub attaches it (PUT
 * /projects/:id/github). The address is checked with the schema the server parses it with before the
 * round trip; the hub's refusal (histories that do not line up, GitHub out of reach) shows as it
 * words it. The answered row replaces the project everywhere, so this section turns into the token
 * card on success.
 */
const AttachGithub = ({ project }: { readonly project: Project }): ReactElement => {
  const attach = useAttachProjectGithub();
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const checked = v.safeParse(ProjectGithubSchema, { githubUrl: url.trim() });
    if (!checked.success) {
      setProblem(url.trim() === '' ? 'Enter the repository URL.' : checked.issues[0].message);
      return;
    }
    setProblem(null);
    attach.mutate(
      { projectId: project.id, githubUrl: checked.output.githubUrl },
      {
        onError: (error) => {
          setProblem(describeFailure(error).message);
        },
      },
    );
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={submit} noValidate>
      <p className="m-0 text-ui leading-normal text-dim">
        Nothing else: a local project clones nothing, so it needs no GitHub token. To put{' '}
        {project.name} on GitHub, attach a repository: an empty one gets the project’s branch on its
        first approved push; one that already holds this project’s history is followed from then on.
        The hub pushes nothing now, and an attached repository cannot be changed or removed later.
      </p>
      <label htmlFor={id} className="text-label font-medium text-dim">
        GitHub repository
      </label>
      <div className="flex gap-2 max-sm:flex-col">
        <TextInput
          id={id}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://github.com/owner/repo"
          className="min-w-0 flex-1"
          value={url}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-error`}
          onChange={(event) => {
            setUrl(event.target.value);
            setProblem(null);
          }}
        />
        <Button type="submit" size="sm" disabled={attach.isPending}>
          {attach.isPending ? 'Attaching…' : 'Attach repository'}
        </Button>
      </div>
      <span id={`${id}-error`}>
        <FieldError message={problem} />
      </span>
    </form>
  );
};

/**
 * What else the hub draws on for this project: today, the GitHub token its clone and its git tools
 * use, or for a local project the form that attaches a GitHub repository.
 */
const DrawnOn = ({
  project,
  gitToken,
}: {
  readonly project: Project;
  readonly gitToken: SecretView | null;
}): ReactElement => {
  const flagged = gitToken === null ? null : expiryText(expiryFlag(gitToken));
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="m-0 text-ui leading-[1.3] font-medium text-dim">
        Also drawn on by this project
      </h3>
      {project.githubUrl === null ? (
        <AttachGithub project={project} />
      ) : (
        <ul className="m-0 list-none overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset">
          <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-3.5 py-2.5 max-sm:grid-cols-[minmax(0,1fr)_auto]">
            <span className="grid gap-1">
              <b className="text-row leading-[1.3] font-medium">GitHub token</b>
              <span className="text-small leading-[1.4] text-dim">
                Git access · clones {shortPlace(project)} and does its agents’ GitHub work
              </span>
            </span>
            <span className="max-sm:col-start-1">
              {gitToken === null ? (
                <Badge tone="warn" size="sm">
                  Required
                </Badge>
              ) : null}
              {gitToken !== null && flagged !== null ? (
                <Badge tone="warn" size="sm">
                  {flagged}
                </Badge>
              ) : null}
              {gitToken !== null && flagged === null ? (
                <TestStatus token={gitToken} by="GitHub" testing={false} failure={null} />
              ) : null}
            </span>
            <Link
              to="/settings/secrets#git-access"
              className={`text-label font-medium ${settingsLink} max-sm:col-start-2 max-sm:row-start-1`}
            >
              {gitToken === null ? 'Add in Settings' : 'Open in Settings'}
            </Link>
          </li>
        </ul>
      )}
    </div>
  );
};

/** The Credentials section of one project. */
export const ProjectCredentials = ({ project }: { readonly project: Project }): ReactElement => {
  const secrets = useSecrets();
  const accounts = useAccounts();
  const projects = useProjects();
  const variables = useServiceVariables();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [attaching, setAttaching] = useState(false);
  // a failed re-read of what is on screen leaves the page, and any dialog open on it, as it is
  if (
    (secrets.isError && secrets.data === undefined) ||
    (accounts.isError && accounts.data === undefined)
  ) {
    return (
      <p role="alert" className="m-4 text-ui text-crit">
        The credentials could not be loaded: {(secrets.error ?? accounts.error)?.message}
      </p>
    );
  }
  if (secrets.data === undefined || accounts.data === undefined) {
    return <Spinner className="m-auto" label="Loading the credentials" />;
  }
  const allProjects = projects.data ?? [project];
  const own = secrets.data.filter(
    (secret) => secret.kind === 'project' && secret.projectId === project.id,
  );
  const gitToken = secrets.data.find((secret) => secret.kind === 'git') ?? null;
  const rows = listedRows(own, variables.data ?? []).filter((row) => row.projectId === project.id);
  return (
    <div data-focus-landing tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
      <div className="mx-auto flex w-full max-w-[900px] flex-col gap-7 px-7 pt-6 pb-14 max-sm:px-4 max-sm:pt-4 max-sm:pb-10">
        <section aria-labelledby="c-hub" className="flex flex-col gap-[18px]">
          <ZoneHeader
            id="c-hub"
            tone="sealed"
            icon="lock"
            title="Held by the hub"
            description={`What ${project.name} runs on. The hub loads these itself; no agent in this project ever sees them.`}
          />
          <AccountChoice project={project} projects={allProjects} accounts={accounts.data} />
          <DrawnOn project={project} gitToken={gitToken} />
        </section>
        <section aria-labelledby="c-env" className="flex flex-col gap-3.5">
          <ZoneHeader
            id="c-env"
            tone="exposed"
            icon="console"
            title={`Given to ${project.name} sessions`}
            badge="Agents can read these"
            description={`Environment variables set in every ${project.name} session. The agents there can read them, so use dev and test values only. Secret values are masked in transcripts and logs; plain config is not.`}
          />
          <ProjectServices
            projectId={project.id}
            projectName={project.name}
            onAttach={() => setAttaching(true)}
            onEdit={(attachment) => setDialog({ kind: 'attachment', attachmentId: attachment.id })}
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <h3 className="m-0 text-ui leading-[1.3] font-medium text-fg">Project secrets</h3>
            <span className="text-small leading-[1.4] text-dim">
              Values you add by hand, or that follow a service
            </span>
            <span className="flex-1" />
            <span className="flex gap-2 max-sm:basis-full">
              <Button
                variant="secondary"
                size="sm"
                className="max-sm:min-h-11 max-sm:text-ui"
                onClick={() => setDialog({ kind: 'import', projectId: project.id })}
              >
                Import .env
              </Button>
              <Button
                size="sm"
                className="max-sm:min-h-11 max-sm:text-ui"
                onClick={() => setDialog({ kind: 'add', projectId: project.id })}
              >
                <Icon name="plus" size={13} />
                Add secret
              </Button>
            </span>
          </div>
          {variables.isError && variables.data === undefined ? (
            <ServiceVariablesFailed message={variables.error.message} />
          ) : null}
          <OneProjectSecrets project={project} rows={rows} onOpen={setDialog} />
          <p className="m-0 text-small leading-[1.45] text-dim">
            Click a row to rename it, change its expiry, make it plain config or a secret, or delete
            it. All projects’ secrets are in{' '}
            <Link to="/settings/secrets" className={settingsLink}>
              Settings › Secrets
            </Link>
            .
          </p>
        </section>
        <RecentChanges
          projectId={project.id}
          projects={allProjects}
          title={`Recent changes in ${project.name}`}
        />
      </div>
      <SecretDialogs
        open={dialog}
        onOpen={setDialog}
        projects={allProjects}
        secrets={secrets.data}
        accounts={accounts.data}
        // this section opens no account dialog, the one place sessions are read
        sessions="loading"
      />
      {attaching ? (
        <AttachDialog
          projectId={project.id}
          projectName={project.name}
          onClose={() => setAttaching(false)}
        />
      ) : null}
    </div>
  );
};
