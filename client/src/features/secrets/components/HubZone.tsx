import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { RequiredCard } from '@/components/ui/RequiredCard';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { useNow } from '@/lib/clock';
import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import { ServerAccessGroup } from '../../hostAccess/components/ServerAccessGroup';
import type { Project } from '../../library/api/types';
import { useTestAccount, useTestSecret, useUpdateAccount } from '../api/queries';
import { expiryFlag, expiryText } from '../logic/expiry';
import { dayMonth, expiryDay, lastUsedLabel } from '../logic/format';
import { footMessage } from './dialogParts';
import type { OpenDialog } from './SecretDialogs';
import { TestStatus } from './TestStatus';

/*
 * The Secrets page's first zone, what only the hub reads: the Claude accounts sessions run on, and
 * the GitHub token clones and the git tools run on. A gap the hub cannot work around (no account, an account with no
 * token, no GitHub token) shows as a dashed Required card in the place of what is missing.
 */

const cardLook =
  'flex flex-col gap-3 rounded-control bg-panel px-4 py-3.5 ring-1 ring-line ring-inset';

const GroupHead = ({
  id,
  title,
  note,
  action,
}: {
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  readonly action?: ReactNode;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
    <h3 id={id} className="m-0 text-ui leading-[1.3] font-medium text-dim">
      {title}
    </h3>
    {note === undefined ? null : <span className="text-small leading-[1.3] text-dim">{note}</span>}
    <span className="flex-1" />
    {action}
  </div>
);

/** "This token expires 15 Nov." or "This token expired 2 Nov.", for a token with a flagged expiry. */
const expiryLine = (token: SecretView): string => {
  const flag = expiryFlag(token);
  const day = token.expiresAt === null ? '' : ` ${expiryDay(token.expiresAt)}`;
  return `This token ${flag.state === 'expired' ? 'expired' : 'expires'}${day}.`;
};

/** A token's dates: last used, saved, and its expiry when it has one. */
const TokenFacts = ({ token }: { readonly token: SecretView }): ReactElement => {
  const now = useNow();
  const flag = expiryFlag(token);
  return (
    <dl className="m-0 grid grid-flow-col grid-rows-2 justify-start gap-x-6 gap-y-1 text-small leading-[1.3]">
      <dt className="text-dim">Last used</dt>
      <dd className="m-0 font-mono">{lastUsedLabel(token.lastUsedAt, now)}</dd>
      <dt className="text-dim">Updated</dt>
      <dd className="m-0 font-mono">{dayMonth(token.updatedAt)}</dd>
      {token.expiresAt === null ? null : (
        <>
          <dt className="text-dim">Expires</dt>
          <dd className={flag.state === 'later' ? 'm-0 font-mono' : 'm-0 font-mono text-warn'}>
            {expiryDay(token.expiresAt)}
          </dd>
        </>
      )}
    </dl>
  );
};

const ProjectChips = ({ names }: { readonly names: ReadonlyArray<string> }): ReactElement => (
  <div className="flex flex-wrap items-center gap-1.5 text-label leading-none text-dim">
    Used by
    {names.map((name) => (
      <span key={name} className="rounded-chip bg-hover px-1.5 py-[3px] text-micro text-fg">
        {name}
      </span>
    ))}
  </div>
);

/** What goes before the name at `index` in a list of `count`: nothing, a comma, or "and". */
const joiner = (index: number, count: number): string => {
  if (index === 0) {
    return '';
  }
  return index === count - 1 ? ' and ' : ', ';
};

/** Who runs on the account: the default's followers, and the projects picked for it. */
const UsedBy = ({
  account,
  projects,
}: {
  readonly account: AccountView;
  readonly projects: ReadonlyArray<Project>;
}): ReactElement => {
  const own = projects.filter((project) => account.projectIds.includes(project.id));
  const following = projects.filter((project) => project.accountId === null);
  if (account.isDefault) {
    return (
      <>
        <p className="m-0 text-label leading-[1.45] text-dim">
          The fallback, and the account for every project without one of its own
          {following.length === 0 ? '.' : ': '}
          {following.map((project, index) => (
            <span key={project.id}>
              {joiner(index, following.length)}
              <span className="text-prose">{project.name}</span>
            </span>
          ))}
          {following.length === 0 ? '' : ' now.'}
        </p>
        {own.length === 0 ? null : <ProjectChips names={own.map((project) => project.name)} />}
      </>
    );
  }
  return own.length === 0 ? (
    <p className="m-0 text-label leading-[1.45] text-dim">
      No project runs on it yet. Pick projects with Edit, or on a project’s Credentials section.
    </p>
  ) : (
    <ProjectChips names={own.map((project) => project.name)} />
  );
};

/** One ready account: name, Default, who uses it, its token's dates, Test and the rest. */
const AccountCard = ({
  account,
  token,
  projects,
  onOpen,
}: {
  readonly account: AccountView;
  readonly token: SecretView;
  readonly projects: ReadonlyArray<Project>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const test = useTestAccount();
  const update = useUpdateAccount();
  const headingId = `account-${account.id}`;
  const heading = useRef<HTMLHeadingElement>(null);
  // Make default's button is gone once it works, so focus moves to the card and the change is said
  const [announced, setAnnounced] = useState('');
  const [focusWhenDefault, setFocusWhenDefault] = useState(false);
  // focus moves once the card has re-rendered as the default, with the button already gone
  useEffect(() => {
    if (focusWhenDefault && account.isDefault) {
      heading.current?.focus();
      setFocusWhenDefault(false);
    }
  }, [focusWhenDefault, account.isDefault]);
  const flagged = expiryText(expiryFlag(token));
  return (
    <article aria-labelledby={headingId} className={cardLook}>
      <p role="status" className="sr-only">
        {announced}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <h4
          ref={heading}
          id={headingId}
          tabIndex={-1}
          className="m-0 text-row leading-[1.3] font-medium outline-none"
        >
          {account.name}
        </h4>
        {account.isDefault ? (
          <Badge tone="accent" size="sm">
            Default
          </Badge>
        ) : null}
        {flagged === null ? null : (
          <Badge tone="warn" size="sm">
            {flagged}
          </Badge>
        )}
        <span className="ml-auto flex flex-none gap-0.5">
          {account.isDefault ? null : (
            <Button
              variant="ghost"
              size="sm"
              className="px-1.5"
              aria-disabled={update.isPending}
              onClick={() => {
                if (!update.isPending) {
                  update.mutate(
                    { id: account.id, makeDefault: true },
                    {
                      onSuccess: () => {
                        setAnnounced(`${account.name} is now the default`);
                        setFocusWhenDefault(true);
                      },
                    },
                  );
                }
              }}
            >
              Make default
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="px-1.5"
            aria-label={`Edit ${account.name}`}
            onClick={() => onOpen({ kind: 'account', account, openToken: false })}
          >
            Edit
          </Button>
        </span>
      </div>
      <UsedBy account={account} projects={projects} />
      <TokenFacts token={token} />
      <div className="flex flex-wrap items-center gap-2.5 border-t border-line pt-2.5">
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={test.isPending}
          onClick={() => {
            if (!test.isPending) {
              test.mutate(account.id);
            }
          }}
        >
          {token.testResult === 'refused' || token.testResult === 'unreachable'
            ? 'Test again'
            : 'Test'}
        </Button>
        <TestStatus
          token={token}
          by="Claude"
          testing={test.isPending}
          failure={test.error === null ? null : footMessage(test.error)}
        />
        <span className="flex-1" />
        <Button
          variant={token.testResult === 'refused' ? 'warn-outline' : 'ghost'}
          size="sm"
          aria-label={`Replace the token for ${account.name}`}
          onClick={() => onOpen({ kind: 'account', account, openToken: true })}
        >
          Replace token
        </Button>
      </div>
      {token.testResult === 'refused' ? (
        <p className="m-0 text-small leading-[1.45] text-dim">
          Claude refused this token. Replace it with a fresh one from{' '}
          <code className="font-mono">claude setup-token</code>, then Test again. A Test runs one
          real turn on this account’s plan.
        </p>
      ) : null}
      {update.error === null ? null : (
        <span role="alert" className="text-small text-crit">
          {footMessage(update.error)}
        </span>
      )}
    </article>
  );
};

/** An account with no token: what it stops, and the way to add one. */
const NeedsTokenCard = ({
  account,
  projects,
  onOpen,
}: {
  readonly account: AccountView;
  readonly projects: ReadonlyArray<Project>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const runs = account.isDefault
    ? projects.filter((project) => project.accountId === null || project.accountId === account.id)
    : projects.filter((project) => account.projectIds.includes(project.id));
  return (
    <RequiredCard
      id={`account-${account.id}`}
      title={`${account.name} has no token`}
      description={
        <>
          No session on it can run until it has one
          {runs.length === 0
            ? '.'
            : `: ${runs.map((project) => project.name).join(', ')} ${runs.length === 1 ? 'runs' : 'run'} on it.`}
          {account.isDefault ? ' It is the default.' : ''}
        </>
      }
      action={
        <span className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onOpen({ kind: 'account', account, openToken: true })}>
            <Icon name="plus" size={13} />
            Add token
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Edit ${account.name}`}
            onClick={() => onOpen({ kind: 'account', account, openToken: true })}
          >
            Edit
          </Button>
        </span>
      }
    />
  );
};

/** Model access: one card per Claude account, or the Required card when there is none. */
const ModelAccess = ({
  accounts,
  projects,
  onOpen,
}: {
  readonly accounts: ReadonlyArray<AccountView>;
  readonly projects: ReadonlyArray<Project>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => (
  <section
    id="model-access"
    aria-labelledby="g-model"
    className="flex scroll-mt-4 flex-col gap-2.5"
  >
    <GroupHead
      id="g-model"
      title="Model access"
      note="Claude today; other providers join this group."
      // while the Required card shows, it is the one way in
      action={
        accounts.length === 0 ? undefined : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onOpen({ kind: 'account', account: null, openToken: false })}
          >
            <Icon name="plus" size={13} />
            Add account
          </Button>
        )
      }
    />
    <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2.5 max-sm:grid-cols-1">
      {accounts.length === 0 ? (
        <RequiredCard
          id="no-account"
          title="No Claude account yet"
          description="No session can start until the hub has one. The first account you add becomes the default."
          action={
            <Button onClick={() => onOpen({ kind: 'account', account: null, openToken: false })}>
              <Icon name="plus" size={14} />
              Add a Claude account
            </Button>
          }
        />
      ) : (
        accounts.map((account) =>
          account.token === null ? (
            <NeedsTokenCard
              key={account.id}
              account={account}
              projects={projects}
              onOpen={onOpen}
            />
          ) : (
            <AccountCard
              key={account.id}
              account={account}
              token={account.token}
              projects={projects}
              onOpen={onOpen}
            />
          ),
        )
      )}
    </div>
  </section>
);

/** The GitHub token's card, or the Required card while there is none. */
export const GitTokenCard = ({
  token,
  onOpen,
}: {
  readonly token: SecretView | null;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => {
  const test = useTestSecret();
  if (token === null) {
    return (
      <RequiredCard
        id="no-git-token"
        title="No GitHub token yet"
        description="Projects from GitHub can’t be cloned, and agents’ git tools can’t reach GitHub, until the hub has one. Agents never hold it."
        action={
          <Button size="sm" onClick={() => onOpen({ kind: 'git', token: null })}>
            <Icon name="plus" size={13} />
            Add GitHub token
          </Button>
        }
      />
    );
  }
  const flagged = expiryText(expiryFlag(token));
  return (
    <article aria-labelledby="git-token" className={cardLook}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 id="git-token" className="m-0 text-row leading-[1.3] font-medium">
          GitHub token
        </h4>
        {flagged === null ? null : (
          <Badge tone="warn" size="sm">
            {flagged}
          </Badge>
        )}
      </div>
      <p className="m-0 text-label leading-[1.45] text-dim">
        Clones every project’s repository, and the hub’s git tools use it for agents’ fetches,
        pushes, pull requests, issues and CI. Agents never hold the token.
      </p>
      <TokenFacts token={token} />
      <div className="flex flex-wrap items-center gap-2.5 border-t border-line pt-2.5">
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={test.isPending}
          onClick={() => {
            if (!test.isPending) {
              test.mutate(token.id);
            }
          }}
        >
          {token.testResult === 'refused' || token.testResult === 'unreachable'
            ? 'Test again'
            : 'Test'}
        </Button>
        <TestStatus
          token={token}
          by="GitHub"
          testing={test.isPending}
          failure={test.error === null ? null : footMessage(test.error)}
        />
        <span className="flex-1" />
        <Button
          variant={token.testResult === 'refused' || flagged !== null ? 'warn-outline' : 'ghost'}
          size="sm"
          aria-label="Replace the GitHub token"
          onClick={() => onOpen({ kind: 'git', token })}
        >
          Replace
        </Button>
      </div>
      {token.testResult === 'refused' || flagged !== null ? (
        <p className="m-0 text-small leading-[1.45] text-dim">
          {token.testResult === 'refused'
            ? 'GitHub refused this token, so clones and the git tools fail until it is replaced. '
            : ''}
          {flagged === null ? '' : `${expiryLine(token)} `}
          Replace it with a fresh one, then Test again.
        </p>
      ) : null}
    </article>
  );
};

/** The zone: its header, Model access, then Git access. */
export const HubZone = ({
  accounts,
  gitToken,
  projects,
  onOpen,
}: {
  readonly accounts: ReadonlyArray<AccountView>;
  readonly gitToken: SecretView | null;
  readonly projects: ReadonlyArray<Project>;
  readonly onOpen: (dialog: OpenDialog) => void;
}): ReactElement => (
  <section aria-labelledby="z-hub" className="flex flex-col gap-[18px]">
    <ZoneHeader
      id="z-hub"
      tone="sealed"
      icon="lock"
      title="Held by the hub"
      description="The hub loads these for its own calls. They never reach an agent, a session, a transcript or a log."
    />
    <ModelAccess accounts={accounts} projects={projects} onOpen={onOpen} />
    <section id="git-access" aria-labelledby="g-git" className="flex scroll-mt-4 flex-col gap-2.5">
      <GroupHead id="g-git" title="Git access" />
      <GitTokenCard token={gitToken} onOpen={onOpen} />
    </section>
    <ServerAccessGroup />
  </section>
);
