import { plural } from '@/lib/words';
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
import type { ServiceVariableView } from '@shared/validation/ServiceAttachment';

import type { Project } from '../../library/api/types';
import { sourceTag } from '../../services/logic/variables';
import { projectAccount } from '../logic/accounts';
import { expiryFlag, expiryText, needsReplacing } from '../logic/expiry';
import { dayMonth, expiryDay, lastUsedLabel } from '../logic/format';
import type { ListedRow } from '../logic/listedRows';
import { rowKey, rowMatches } from '../logic/listedRows';
import type { OpenDialog } from './SecretDialogs';

/*
 * A table of project variables: variable, friendly name, last used, updated, expiry and Replace. A
 * plain-config variable carries a Plain tag and its value under the name. A click on a row (or its
 * variable) opens it to rename it, change its expiry, switch it between secret and plain, or
 * delete it. A variable that follows a service is listed beside them, read-only and tagged with
 * its source; its Edit opens the attachment that gives it. The Secrets page groups the table by
 * project under folding headers; a project's Credentials section shows its own rows alone.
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

/** What a service variable's name cell says: its friendly name, then where the value comes from. */
const SourceCell = ({ variable }: { readonly variable: ServiceVariableView }): ReactElement => (
  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-prose">
    {variable.label === null ? null : <span className="truncate">{variable.label}</span>}
    <Badge tone="accent" size="sm" className="flex-none">
      from {sourceTag(variable)}
    </Badge>
  </span>
);

/**
 * A variable a service gives: nothing here changes it, so its action is Edit, which opens the
 * attachment (its name, what it carries, and its removal are there), and it has no expiry.
 */
const ServiceRow = ({
  variable,
  onOpen,
}: {
  readonly variable: ServiceVariableView;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const now = useNow();
  const open = (): void =>
    onOpen({ kind: 'attachment', attachmentId: variable.attachment.id, variableId: variable.id });
  return (
    <div
      role="row"
      onClick={open}
      className={cx(
        'grid min-h-row cursor-pointer items-center gap-x-3 gap-y-1 border-b border-line px-3.5 py-1.5 text-row last:border-b-0 hover:bg-surface-2',
        columns,
      )}
    >
      <span role="cell" className="min-w-0 max-sm:col-start-1 max-sm:row-start-1">
        <button
          type="button"
          aria-label={`Open ${variable.envName} in its attachment`}
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
          className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-mono text-label text-acc-2 hover:underline"
        >
          {variable.envName}
        </button>
      </span>
      <span role="cell" className="min-w-0 max-sm:col-start-1 max-sm:row-start-2">
        <SourceCell variable={variable} />
      </span>
      <span role="cell" className="font-mono text-meta text-dim max-sm:hidden">
        {lastUsedLabel(variable.lastUsedAt, now)}
      </span>
      <span role="cell" className="font-mono text-meta text-dim max-sm:hidden">
        {dayMonth(variable.updatedAt)}
      </span>
      <span
        role="cell"
        className="font-mono text-meta text-dim max-sm:col-start-1 max-sm:row-start-3"
      >
        none
      </span>
      <span
        role="cell"
        className="flex justify-end max-sm:col-start-2 max-sm:row-span-3 max-sm:row-start-1"
      >
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Edit ${variable.envName}`}
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
        >
          Edit
        </Button>
      </span>
    </div>
  );
};

const RowOf = ({
  row,
  onOpen,
}: {
  readonly row: ListedRow;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement =>
  row.kind === 'secret' ? (
    <SecretRow secret={row.secret} onOpen={onOpen} />
  ) : (
    <ServiceRow variable={row.variable} onOpen={onOpen} />
  );

/** One project's rows, under its folding header on the Secrets page. */
const ProjectGroup = ({
  project,
  rows,
  services,
  accounts,
  onOpen,
}: {
  readonly project: Project;
  readonly rows: ReadonlyArray<ListedRow>;
  /** How many services the project attaches. */
  readonly services: number;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const [open, setOpen] = useState(true);
  const { account } = projectAccount(project, accounts);
  return (
    <div role="rowgroup" aria-label={project.name}>
      <CollapsibleGroupHeader
        label={project.name}
        open={open}
        onOpenChange={setOpen}
        chevronFirst
        countTone="dim"
        count={[
          plural(rows.length, 'variable'),
          ...(services === 0 ? [] : [plural(services, 'service')]),
          ...(account === null ? [] : [`runs on ${account.name}`]),
        ].join(' · ')}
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
      {open ? rows.map((row) => <RowOf key={rowKey(row)} row={row} onOpen={onOpen} />) : null}
    </div>
  );
};

type Chip =
  | { readonly kind: 'all' }
  | { readonly kind: 'project'; readonly id: number }
  | { readonly kind: 'expiring' };

/** The Secrets page's table of every project's secrets, with its filter chips and search. */
export const ProjectSecretsTable = ({
  rows: listed,
  services,
  projects,
  accounts,
  onOpen,
}: {
  /** Every project's variables: the typed secrets and the service extras. */
  readonly rows: ReadonlyArray<ListedRow>;
  /** How many services each project attaches, by project id. */
  readonly services: ReadonlyMap<number, number>;
  readonly projects: ReadonlyArray<Project>;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const [held, setChip] = useState<Chip>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const withSecrets = projects.filter((project) =>
    listed.some((row) => row.projectId === project.id),
  );
  const expiring = listed.filter(
    (row) => row.kind === 'secret' && needsReplacing(expiryFlag(row.secret)),
  );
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
  const shown = listed.filter(
    (row) =>
      rowMatches(row, search) &&
      (chip.kind !== 'project' || row.projectId === chip.id) &&
      (chip.kind !== 'expiring' ||
        (row.kind === 'secret' && needsReplacing(expiryFlag(row.secret)))),
  );
  const groups = withSecrets
    .map((project) => ({
      project,
      rows: shown.filter((row) => row.projectId === project.id),
    }))
    .filter((group) => group.rows.length > 0);
  if (listed.length === 0) {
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
            count={listed.length}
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
              count={listed.filter((row) => row.projectId === project.id).length}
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
              rows={group.rows}
              services={services.get(group.project.id) ?? 0}
              accounts={accounts}
              onOpen={onOpen}
            />
          ))
        )}
      </div>
      <p className="m-0 text-small leading-[1.45] text-dim">
        Click a row to rename it, change its expiry, make it plain config or a secret, or delete it.
        A row that follows a service is changed in its attachment: its Edit opens it.
      </p>
    </>
  );
};

/** One project's variables alone, for its Credentials section. */
export const OneProjectSecrets = ({
  project,
  rows,
  onOpen,
}: {
  readonly project: Project;
  readonly rows: ReadonlyArray<ListedRow>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement =>
  rows.length === 0 ? (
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
        {rows.map((row) => (
          <RowOf key={rowKey(row)} row={row} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );

/** The line above a variable list when the variables from services could not be read. */
export const ServiceVariablesFailed = ({ message }: { readonly message: string }): ReactElement => (
  <p role="alert" className="m-0 text-small leading-[1.45] text-crit">
    The variables that come from services could not be loaded, so they are missing from this list:{' '}
    {message}
  </p>
);
