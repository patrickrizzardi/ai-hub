import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { inBackground } from '@/lib/background';
import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import { useProjects } from '../library/api/queries';
import type { Project } from '../library/api/types';
import { useServiceVariables } from '../services/api/attachments';
import { useAllAttachments } from '../services/api/queries';
import { useRunningWindow } from '../sessions/api/boundedReads';
import { useAccounts, useSecrets } from './api/queries';
import { HubZone } from './components/HubZone';
import { ProjectSecretsTable, ServiceVariablesFailed } from './components/ProjectSecrets';
import { RecentChanges } from './components/RecentChanges';
import type { OpenDialog } from './components/SecretDialogs';
import { SecretDialogs } from './components/SecretDialogs';
import { listedRows } from './logic/listedRows';
import { secretsSummary } from './logic/summary';
import { useHashScroll } from '@/lib/useHashScroll';

/** The count line in the page's header: what needs you, then what is saved. */
const CountLine = ({
  secrets,
  accounts,
}: {
  readonly secrets: ReadonlyArray<SecretView>;
  readonly accounts: ReadonlyArray<AccountView>;
}): ReactElement => {
  const { required, expiring, saved } = secretsSummary(secrets, accounts);
  const needAccount =
    accounts.length === 0 || accounts.some((account) => account.status === 'needsToken');
  const warnLink = 'flex items-center gap-2 text-warn no-underline hover:text-fg';
  const dot = <span aria-hidden="true" className="size-[7px] rounded-round bg-warn" />;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label leading-none whitespace-nowrap text-dim"
    >
      {required === 0 ? null : (
        <a href={needAccount ? '#model-access' : '#git-access'} className={warnLink}>
          {dot}
          {required} required
        </a>
      )}
      {expiring === 0 ? null : (
        <a href="#z-proj" className={warnLink}>
          {dot}
          {expiring} expiring
        </a>
      )}
      <span>{saved} saved</span>
    </div>
  );
};

/** What the hub keeps out of this page, because it needs them before it can open it. */
const EnvFileNote = (): ReactElement => (
  <aside aria-labelledby="g-env" className="flex flex-col gap-2.5">
    <h3 id="g-env" className="m-0 text-ui leading-[1.3] font-medium text-dim">
      Stays in the environment file
    </h3>
    <div className="grid gap-2 rounded-control bg-bg px-3.5 py-3 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
      <p className="m-0">
        The hub needs these before it can open this page, so they live in its environment file and
        nowhere here:
      </p>
      <ul className="m-0 grid gap-1 pl-4 text-prose">
        <li>the encryption key that seals every secret on this page</li>
        <li>the database and cache passwords</li>
        <li>server settings such as ports and the public address</li>
      </ul>
      <p className="m-0">An imported .env that holds any of them leaves them out.</p>
    </div>
  </aside>
);

const Page = ({
  secrets,
  accounts,
  projects,
}: {
  readonly secrets: ReadonlyArray<SecretView>;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly projects: ReadonlyArray<Project>;
}): ReactElement => {
  const sessions = useRunningWindow();
  const variables = useServiceVariables();
  const attachments = useAllAttachments();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const projectSecrets = secrets.filter((secret) => secret.kind === 'project');
  const rows = listedRows(projectSecrets, variables.data ?? []);
  const services = new Map<number, number>();
  for (const { projectId } of attachments.data ?? []) {
    services.set(projectId, (services.get(projectId) ?? 0) + 1);
  }
  const gitToken = secrets.find((secret) => secret.kind === 'git') ?? null;
  return (
    <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-7 px-8 pt-7 pb-16 max-sm:gap-6 max-sm:px-4 max-sm:pt-5 max-sm:pb-10">
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="flex max-w-[620px] min-w-0 flex-col gap-1.5">
          {/* where focus lands when the control that opened a dialog has gone (Dialog.tsx) */}
          <h1
            data-focus-landing
            tabIndex={-1}
            className="m-0 text-title font-semibold outline-none"
          >
            Secrets
          </h1>
          <p className="m-0 text-ui leading-normal text-dim">
            Every key and token the hub holds, sealed with its encryption key. A value is
            write-only: once saved it can be tested or replaced, and it is never shown again.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <CountLine secrets={secrets} accounts={accounts} />
          <Button
            variant="secondary"
            onClick={() => setDialog({ kind: 'import', projectId: null })}
            disabled={projects.length === 0}
          >
            <Icon name="upload" size={14} />
            Import .env
          </Button>
        </div>
      </header>
      <HubZone accounts={accounts} gitToken={gitToken} projects={projects} onOpen={setDialog} />
      <section
        id="z-proj"
        aria-labelledby="z-proj-title"
        className="flex scroll-mt-4 flex-col gap-3.5"
      >
        <ZoneHeader
          id="z-proj-title"
          tone="exposed"
          icon="console"
          title="Given to project sessions"
          badge="Agents can read these"
          description="Each one is an environment variable inside its project’s sessions, so the agents there can read it. Use dev and test values only. Secret values are masked in transcripts and logs; plain config is not."
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={projects.length === 0}
                onClick={() => setDialog({ kind: 'import', projectId: null })}
              >
                Import .env
              </Button>
              <Button
                size="sm"
                disabled={projects.length === 0}
                onClick={() => setDialog({ kind: 'add', projectId: null })}
              >
                <Icon name="plus" size={13} />
                Add secret
              </Button>
            </>
          }
        />
        <InlineNotice tone="info">
          <span className="flex items-center gap-2">
            <Icon name="database" size={13} className="flex-none" />
            Database and cache connections, and their sealed passwords, are on each project’s
            Credentials tab, under Services.
          </span>
        </InlineNotice>
        {variables.isError && variables.data === undefined ? (
          <ServiceVariablesFailed message={variables.error.message} />
        ) : null}
        <ProjectSecretsTable
          rows={rows}
          services={services}
          projects={projects}
          accounts={accounts}
          onOpen={setDialog}
        />
      </section>
      <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] items-start gap-6 max-[860px]:grid-cols-1">
        <RecentChanges projectId={null} projects={projects} title="Recent changes" />
        <EnvFileNote />
      </div>
      <SecretDialogs
        open={dialog}
        onOpen={setDialog}
        projects={projects}
        secrets={secrets}
        accounts={accounts}
        sessions={sessions.data?.rows ?? (sessions.isError ? 'failed' : 'loading')}
      />
    </div>
  );
};

/**
 * Settings › Secrets: every key and token the hub holds, laid out by who can read it. Held by the
 * hub: the Claude accounts sessions run on and the GitHub token. Given to project sessions: each
 * project's environment variables, which its agents can read. Then the change log, and what stays
 * in the hub's environment file. Values go in and never come out: every list shows names, dates
 * and what uses each one.
 */
export const SecretsPage = (): ReactElement => {
  const secrets = useSecrets();
  const accounts = useAccounts();
  const projects = useProjects();
  // a failed re-read of what is already on screen leaves the page, and any dialog open on it, as it
  // is; the error page is for a page that has nothing to show
  const failure = secrets.error ?? accounts.error ?? projects.error;
  const nothingToShow =
    secrets.data === undefined || accounts.data === undefined || projects.data === undefined;
  // the error page waits for every read to finish: one failed while another is still loading is
  // still a page that may come up
  const settled = !secrets.isPending && !accounts.isPending && !projects.isPending;
  useHashScroll(!nothingToShow);
  if (failure !== null && nothingToShow && settled) {
    return (
      <EmptyState
        className="h-full"
        title="The secrets could not be loaded"
        description={failure.message}
        action={
          <Button
            variant="secondary"
            onClick={() => {
              for (const query of [secrets, accounts, projects]) {
                inBackground(query.refetch());
              }
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }
  if (nothingToShow) {
    return (
      <div className="flex h-full min-h-[320px]">
        <Spinner className="m-auto" label="Loading the secrets" />
      </div>
    );
  }
  return <Page secrets={secrets.data} accounts={accounts.data} projects={projects.data} />;
};
