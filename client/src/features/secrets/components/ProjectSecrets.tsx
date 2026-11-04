import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { CopyButton } from '@/components/ui/CopyButton';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { SearchBox } from '@/components/ui/SearchBox';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import type { Project } from '../../library/api/types';
import { projectAccount } from '../logic/accounts';
import { expiryFlag, expiryText, needsReplacing } from '../logic/expiry';
import { dayMonth, expiryDay, lastUsedLabel, plural } from '../logic/format';
import type { OpenDialog } from './SecretDialogs';

/*
 * A table of project secrets: variable, friendly name, last used, updated, expiry and Replace. A
 * plain-config variable carries a Plain tag and its value under the name. A click on a row (or its
 * variable) opens it to rename it, change its expiry, switch it between secret and plain, or
 * delete it. The Secrets page groups it by project under folding headers; a project's Credentials
 * section shows its own rows alone.
 */

const columns =
  'grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_92px_80px_128px_78px] max-sm:grid-cols-[minmax(0,1fr)_auto]';

const HeadRow = (): ReactElement => (
  <div
    role="row"
    className={cx(
      'grid h-row-head items-center gap-x-3 border-b border-line px-3.5 text-meta font-medium text-dim max-sm:hidden',
      columns,
    )}
  >
    <span role="columnheader">Variable</span>
    <span role="columnheader">Name</span>
    <span role="columnheader">Last used</span>
    <span role="columnheader">Updated</span>
    <span role="columnheader">Expires</span>
    <span role="columnheader" className="sr-only">
      Actions
    </span>
  </div>
);

const ExpiryCell = ({ secret }: { readonly secret: SecretView }): ReactElement => {
  const flag = expiryFlag(secret);
  const flagged = expiryText(flag, true);
  if (flagged !== null) {
    return (
      <Badge tone={flag.state === 'expired' ? 'crit' : 'warn'} size="sm">
        {flagged}
      </Badge>
    );
  }
  return (
    <span className="font-mono text-meta text-dim">
      {secret.expiresAt === null ? 'none' : expiryDay(secret.expiresAt)}
    </span>
  );
};

/**
 * A plain variable's value under its name: the mono face, one line (a long or multi-line value is
 * cut at the cell and whole in the tooltip), and a Copy beside it. A value the hub cannot open says
 * so and points at Replace.
 */
const PlainValue = ({
  secret,
  envName,
}: {
  readonly secret: SecretView;
  readonly envName: string;
}): ReactElement =>
  secret.value === null ? (
    <span className="truncate text-meta text-dim">
      The saved value cannot be read. Replace it to see it here.
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2">
      <span className="truncate font-mono text-meta text-prose" title={secret.value}>
        {secret.value}
      </span>
      {/* a Copy press is not a click on the row, which would open the edit dialog */}
      <span
        className="flex-none"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <CopyButton look="text" text={secret.value} label={`Copy ${envName}`} />
      </span>
    </span>
  );

const SecretRow = ({
  secret,
  onOpen,
}: {
  readonly secret: SecretView;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const now = useNow();
  const envName = secret.envName ?? secret.name;
  const flagged = needsReplacing(expiryFlag(secret));
  return (
    <div
      role="row"
      onClick={() => onOpen({ kind: 'edit', secret })}
      className={cx(
        'grid min-h-row cursor-pointer items-center gap-x-3 gap-y-1 border-b border-line px-3.5 py-1.5 text-row last:border-b-0 hover:bg-surface-2',
        columns,
        flagged && 'shadow-[inset_2px_0_0_var(--color-warn)]',
      )}
    >
      <span role="cell" className="min-w-0 max-sm:col-start-1 max-sm:row-start-1">
        <button
          type="button"
          aria-label={`Edit ${envName}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen({ kind: 'edit', secret });
          }}
          className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-mono text-label text-acc-2 hover:underline"
        >
          {envName}
        </button>
      </span>
      <span
        role="cell"
        className="grid min-w-0 gap-0.5 text-ui text-prose max-sm:col-start-1 max-sm:row-start-2"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{secret.name}</span>
          {secret.plain ? (
            <Badge tone="teal" size="sm" className="flex-none">
              Plain
            </Badge>
          ) : null}
          {secret.multiline ? (
            <Badge size="sm" className="flex-none">
              multi-line
            </Badge>
          ) : null}
        </span>
        {secret.plain ? <PlainValue secret={secret} envName={envName} /> : null}
      </span>
      <span role="cell" className="font-mono text-meta text-dim max-sm:hidden">
        {lastUsedLabel(secret.lastUsedAt, now)}
      </span>
      <span role="cell" className="font-mono text-meta text-dim max-sm:hidden">
        {dayMonth(secret.updatedAt)}
      </span>
      <span role="cell" className="max-sm:col-start-1 max-sm:row-start-3">
        <ExpiryCell secret={secret} />
      </span>
      <span
        role="cell"
        className="flex justify-end max-sm:col-start-2 max-sm:row-span-3 max-sm:row-start-1"
      >
        <Button
          variant={flagged ? 'warn-outline' : 'ghost'}
          size="sm"
          aria-label={`Replace ${envName}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen({ kind: 'replace', secret });
          }}
        >
          Replace
        </Button>
      </span>
    </div>
  );
};

/** One project's rows, under its folding header on the Secrets page. */
const ProjectGroup = ({
  project,
  secrets,
  accounts,
  onOpen,
}: {
  readonly project: Project;
  readonly secrets: ReadonlyArray<SecretView>;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const [open, setOpen] = useState(true);
  const { account } = projectAccount(project, accounts);
  return (
    <div role="rowgroup">
      <CollapsibleGroupHeader
        label={project.name}
        open={open}
        onOpenChange={setOpen}
        countTone="dim"
        count={`${plural(secrets.length, 'variable')}${account === null ? '' : ` · runs on ${account.name}`}`}
        actions={
          <>
            <Link
              to={`/projects/${project.id}/credentials`}
              className="rounded-control px-1.5 py-1 text-label font-medium text-acc no-underline hover:text-acc-2 max-sm:hidden"
            >
              Open project
            </Link>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={`Add a secret to ${project.name}`}
              onClick={() => onOpen({ kind: 'add', projectId: project.id })}
            >
              <Icon name="plus" size={14} />
            </Button>
          </>
        }
      />
      {open
        ? secrets.map((secret) => <SecretRow key={secret.id} secret={secret} onOpen={onOpen} />)
        : null}
    </div>
  );
};

const matches = (secret: SecretView, search: string): boolean => {
  const needle = search.trim().toLowerCase();
  return (
    needle === '' ||
    secret.name.toLowerCase().includes(needle) ||
    (secret.envName ?? '').toLowerCase().includes(needle)
  );
};

type Chip =
  | { readonly kind: 'all' }
  | { readonly kind: 'project'; readonly id: number }
  | { readonly kind: 'expiring' };

/** The Secrets page's table of every project's secrets, with its filter chips and search. */
export const ProjectSecretsTable = ({
  secrets,
  projects,
  accounts,
  onOpen,
}: {
  /** The project secrets only. */
  readonly secrets: ReadonlyArray<SecretView>;
  readonly projects: ReadonlyArray<Project>;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const [held, setChip] = useState<Chip>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const withSecrets = projects.filter((project) =>
    secrets.some((secret) => secret.projectId === project.id),
  );
  const expiring = secrets.filter((secret) => needsReplacing(expiryFlag(secret)));
  // a chip whose kind no longer exists (the last expiring secret was replaced, a project's last
  // secret deleted) goes back to All, so the table never filters by a chip that is not on screen
  const gone =
    (held.kind === 'expiring' && expiring.length === 0) ||
    (held.kind === 'project' && !withSecrets.some((project) => project.id === held.id));
  const chip: Chip = gone ? { kind: 'all' } : held;
  useEffect(() => {
    if (gone) {
      setChip({ kind: 'all' });
    }
  }, [gone]);
  const shown = secrets.filter(
    (secret) =>
      matches(secret, search) &&
      (chip.kind !== 'project' || secret.projectId === chip.id) &&
      (chip.kind !== 'expiring' || needsReplacing(expiryFlag(secret))),
  );
  const groups = withSecrets
    .map((project) => ({
      project,
      rows: shown.filter((secret) => secret.projectId === project.id),
    }))
    .filter((group) => group.rows.length > 0);
  if (secrets.length === 0) {
    return (
      <div className="rounded-control bg-panel px-6 py-10 text-center ring-1 ring-line ring-inset">
        <h3 className="m-0 text-body font-medium">No project secrets yet</h3>
        <p className="mx-auto mt-2 mb-0 max-w-[48ch] text-ui leading-normal text-dim">
          {projects.length === 0
            ? 'Create a project first: a project secret belongs to one project’s sessions.'
            : 'Add one, or import a project’s .env file. Each becomes a variable in every session of its project.'}
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label="Show project" className="flex flex-wrap gap-1">
          <FilterChip
            pressed={chip.kind === 'all'}
            onPressedChange={() => setChip({ kind: 'all' })}
            count={secrets.length}
          >
            All
          </FilterChip>
          {withSecrets.map((project) => (
            <FilterChip
              key={project.id}
              pressed={chip.kind === 'project' && chip.id === project.id}
              onPressedChange={(on) =>
                setChip(on ? { kind: 'project', id: project.id } : { kind: 'all' })
              }
              count={secrets.filter((secret) => secret.projectId === project.id).length}
            >
              {project.name}
            </FilterChip>
          ))}
          {expiring.length === 0 ? null : (
            <FilterChip
              pressed={chip.kind === 'expiring'}
              onPressedChange={(on) => setChip(on ? { kind: 'expiring' } : { kind: 'all' })}
              count={expiring.length}
              tip="Due within 30 days, or past its date"
            >
              Expiring
            </FilterChip>
          )}
        </div>
        <span className="flex-1" />
        <SearchBox
          aria-label="Search project secrets"
          placeholder="Search project secrets"
          value={search}
          onValueChange={setSearch}
          className="w-[240px] max-sm:w-full"
        />
      </div>
      <div
        role="table"
        aria-label="Project secrets"
        className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
      >
        <HeadRow />
        {groups.length === 0 ? (
          <div role="row" className="px-3.5 py-6 text-center text-ui text-dim">
            <span role="cell">Nothing matches. Clear the search or pick another filter.</span>
          </div>
        ) : (
          groups.map((group) => (
            <ProjectGroup
              key={group.project.id}
              project={group.project}
              secrets={group.rows}
              accounts={accounts}
              onOpen={onOpen}
            />
          ))
        )}
      </div>
      <p className="m-0 text-small leading-[1.45] text-dim">
        Click a row to rename it, change its expiry, make it plain config or a secret, or delete it.
      </p>
    </>
  );
};

/** One project's secrets alone, for its Credentials section. */
export const OneProjectSecrets = ({
  project,
  secrets,
  onOpen,
}: {
  readonly project: Project;
  readonly secrets: ReadonlyArray<SecretView>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement =>
  secrets.length === 0 ? (
    <div className="rounded-control bg-panel px-6 py-8 text-center ring-1 ring-line ring-inset">
      <h4 className="m-0 text-body font-medium">No secrets in {project.name} yet</h4>
      <p className="mx-auto mt-2 mb-0 max-w-[48ch] text-ui leading-normal text-dim">
        Add one, or import the project’s .env file. Each becomes a variable in every {project.name}{' '}
        session.
      </p>
    </div>
  ) : (
    <div
      role="table"
      aria-label={`${project.name} secrets`}
      className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
    >
      <HeadRow />
      <div role="rowgroup">
        {secrets.map((secret) => (
          <SecretRow key={secret.id} secret={secret} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
