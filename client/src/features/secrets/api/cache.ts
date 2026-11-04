import type { QueryClient } from '@tanstack/react-query';

import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import { isSameOrLater, libraryKeys, upsertLatestRow } from '../../library/api/cache';
import type { Project } from '../../library/api/types';

/** Every key the Secrets page caches under; one place, so a swap and a fetch never disagree. */
export const secretKeys = {
  all: ['secrets'] as const,
  /** Every secret of the user, every kind (GET /secrets). */
  list: ['secrets', 'list'] as const,
  accounts: ['secrets', 'accounts'] as const,
  /** The change log, all of it or one project's; each page read by its `before` cursor. */
  events: (projectId: number | null) => ['secrets', 'events', projectId ?? 'all'] as const,
  eventsAll: ['secrets', 'events'] as const,
};

/**
 * A secret the hub answered or pushed: in the list, and in the account whose token it is. Both
 * writes keep the newer copy (`isSameOrLater`), so a late answer never puts an older token view
 * (an earlier lastUsedAt or Test result) on an account card.
 */
export const swapSecret = (client: QueryClient, secret: SecretView): void => {
  client.setQueryData<Array<SecretView>>(secretKeys.list, (list) => upsertLatestRow(list, secret));
  client.setQueryData<Array<AccountView>>(secretKeys.accounts, (accounts) =>
    accounts?.map((account) =>
      account.token?.id === secret.id && isSameOrLater(account.token, secret)
        ? { ...account, token: secret }
        : account,
    ),
  );
};

export const dropSecret = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<SecretView>>(secretKeys.list, (list) =>
    list?.filter((secret) => secret.id !== id),
  );
};

/**
 * The projects an account holds, as the projects list says: a project's `accountId` is the truth,
 * so every account's `projectIds` is set from it whenever a project moves.
 */
const withProjects = (
  accounts: ReadonlyArray<AccountView>,
  projects: ReadonlyArray<Project>,
): Array<AccountView> =>
  accounts.map((account) => ({
    ...account,
    projectIds: projects
      .filter((project) => project.accountId === account.id)
      .map((project) => project.id),
  }));

/**
 * An account the hub answered with after a write by this page. Its view is the account's whole
 * state, so the rest follows from it with no refetch: the other accounts stop being the default
 * when it became the default, and lose the projects it took; the projects it lists run on it and
 * the ones it dropped follow the default again; its token is the one in the secrets list. The hub
 * also pushes each project it moved, which lands on the same rows. A view older than the held
 * copy (a late answer after a newer push, or the reverse) is dropped whole, as every other row is
 * (`isSameOrLater`).
 */
export const swapAccount = (client: QueryClient, account: AccountView): void => {
  const current = client
    .getQueryData<Array<AccountView>>(secretKeys.accounts)
    ?.find((candidate) => candidate.id === account.id);
  if (current !== undefined && !isSameOrLater(current, account)) {
    return;
  }
  const before = current?.token;
  // a removed token is gone from the store, and a replaced one keeps its id
  if (before !== undefined && before !== null && account.token?.id !== before.id) {
    dropSecret(client, before.id);
  }
  if (account.token !== null) {
    const { token } = account;
    client.setQueryData<Array<SecretView>>(secretKeys.list, (list) => upsertLatestRow(list, token));
  }
  client.setQueryData<Array<Project>>(libraryKeys.projects, (projects) =>
    projects?.map((project) => {
      if (account.projectIds.includes(project.id)) {
        return { ...project, accountId: account.id };
      }
      return project.accountId === account.id ? { ...project, accountId: null } : project;
    }),
  );
  client.setQueryData<Array<AccountView>>(secretKeys.accounts, (accounts) => {
    if (accounts === undefined) {
      return undefined;
    }
    const others = accounts
      .filter((held) => held.id !== account.id)
      .map((held) => ({
        ...held,
        isDefault: account.isDefault ? false : held.isDefault,
        projectIds: held.projectIds.filter((id) => !account.projectIds.includes(id)),
      }));
    const index = accounts.findIndex((held) => held.id === account.id);
    // a new account goes at the end: the list is oldest first, as the hub answers it
    return index === -1
      ? [...others, account]
      : [...others.slice(0, index), account, ...others.slice(index)];
  });
};

/** An account the hub deleted: its projects follow the default, and its token is gone. */
export const dropAccount = (client: QueryClient, account: AccountView): void => {
  client.setQueryData<Array<AccountView>>(secretKeys.accounts, (accounts) =>
    accounts?.filter((held) => held.id !== account.id),
  );
  client.setQueryData<Array<Project>>(libraryKeys.projects, (projects) =>
    projects?.map((project) =>
      project.accountId === account.id ? { ...project, accountId: null } : project,
    ),
  );
  if (account.token !== null) {
    dropSecret(client, account.token.id);
  }
};

/**
 * A project row the hub answered with or pushed: into the projects list, and every account's
 * `projectIds` read again from the list, so a project moved by PUT /projects/:id/account, or by
 * another account's save, shows on the right card.
 */
export const swapProjectAccount = (client: QueryClient, project: Project): void => {
  client.setQueryData<Array<Project>>(libraryKeys.projects, (projects) =>
    upsertLatestRow(projects, project),
  );
  syncAccountProjects(client);
};

/** Every account's `projectIds` set from the projects list, the one place a project's account lives. */
export const syncAccountProjects = (client: QueryClient): void => {
  const projects = client.getQueryData<Array<Project>>(libraryKeys.projects);
  if (projects === undefined) {
    return;
  }
  client.setQueryData<Array<AccountView>>(secretKeys.accounts, (accounts) =>
    accounts === undefined ? undefined : withProjects(accounts, projects),
  );
};
