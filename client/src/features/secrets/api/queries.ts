import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
} from '@tanstack/react-query';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AccountView } from '@shared/validation/Account';
import type { SecretEventPage, SecretImportResult, SecretView } from '@shared/validation/Secret';
import { inBackground } from '@/lib/background';

import { planLimitsKey } from '../../../app/planLimits';
import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { Project } from '../../library/api/types';
import {
  dropAccount,
  dropSecret,
  secretKeys,
  swapAccount,
  swapProjectAccount,
  swapSecret,
} from './cache';

/*
 * Every Secrets read and write. Paths follow server/transport/http/secrets.ts and accounts.ts. A
 * value goes out in a body and never comes back: every answer is a view without it. Each write
 * answers with the whole row, swapped into the cache with no refetch; the change log, which no
 * answer carries, is read again after each write.
 */

const pageSize = 20;

/*
 * A mutation that carries a value, a token or import items has `gcTime: 0`: TanStack Query keeps a
 * finished mutation, its variables included, for five minutes by default, and a secret must not sit
 * in the page's memory that long. With 0 the mutation leaves the cache as the dialog that made it
 * unmounts.
 */
const forgetVariables = { gcTime: 0 } as const;

/** Every secret the user holds, of every kind. */
export const useSecrets = (): UseQueryResult<Array<SecretView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: secretKeys.list,
    queryFn: async () => request('GET', '/secrets'),
  });
};

/** The user's Claude accounts, oldest first, each with its token's view and its projects. */
export const useAccounts = (): UseQueryResult<Array<AccountView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: secretKeys.accounts,
    queryFn: async () => request('GET', '/accounts'),
  });
};

/** The change log, newest first, a page at a time; `projectId` narrows it to one project's. */
export const useSecretEvents = (
  projectId: number | null,
): UseInfiniteQueryResult<InfiniteData<SecretEventPage, number | null>, ApiError> => {
  const request = useRequest();
  return useInfiniteQuery({
    queryKey: secretKeys.events(projectId),
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const query = new URLSearchParams({ limit: String(pageSize) });
      if (projectId !== null) {
        query.set('projectId', String(projectId));
      }
      if (pageParam !== null) {
        query.set('before', String(pageParam));
      }
      return request<SecretEventPage>('GET', `/secrets/events?${query.toString()}`);
    },
    getNextPageParam: (page) => page.nextBefore,
  });
};

/**
 * After an account write the top bar's plan meters read their answer again: it carries each
 * account's name and whether it is the default, and a new account's figures need an entry to land in.
 */
const usePlanMeterRefresh = (): (() => void) => {
  const client = useQueryClient();
  return () => inBackground(client.invalidateQueries({ queryKey: planLimitsKey }));
};

/** After a write the log has a new line no answer carried: every open log reads again. */
const useLogRefresh = (): (() => void) => {
  const client = useQueryClient();
  return () => inBackground(client.invalidateQueries({ queryKey: secretKeys.eventsAll }));
};

export interface ProjectSecretInput {
  readonly kind: 'project';
  readonly projectId: number;
  readonly envName: string;
  readonly name: string;
  readonly value: string;
  readonly expiresAt: string | null;
  /** Plain config (true) is shown and not hidden in agents' output; a secret (false) is. */
  readonly plain: boolean;
}

export interface GitSecretInput {
  readonly kind: 'git';
  readonly value: string;
  readonly expiresAt: string | null;
}

/** Saves a new project secret or the GitHub token; a refusal (400, 409) lands in `error`. */
export const useCreateSecret = (): UseMutationResult<
  SecretView,
  ApiError,
  ProjectSecretInput | GitSecretInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    ...forgetVariables,
    mutationFn: async (input) => request<SecretView>('POST', '/secrets', input),
    onSuccess: (secret) => {
      swapSecret(client, secret);
      refreshLog();
    },
  });
};

export interface SecretPatchInput {
  readonly id: number;
  readonly name?: string;
  readonly value?: string;
  /** null clears the expiry; left out keeps it. */
  readonly expiresAt?: string | null;
  /** Switches a project variable between plain config (true) and a secret (false); left out keeps it. */
  readonly plain?: boolean;
}

export const useUpdateSecret = (): UseMutationResult<SecretView, ApiError, SecretPatchInput> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    ...forgetVariables,
    mutationFn: async ({ id, ...patch }) => request<SecretView>('PATCH', `/secrets/${id}`, patch),
    onSuccess: (secret) => {
      swapSecret(client, secret);
      refreshLog();
    },
  });
};

/**
 * Deletes a secret. One something uses is refused with 409 and every reason in the error's body
 * (`reasonsOf`), and stays.
 */
export const useDeleteSecret = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/secrets/${id}`),
    onSuccess: (_answer, id) => {
      dropSecret(client, id);
      refreshLog();
    },
  });
};

/** Asks GitHub whether the token works; the answer carries the result and its time. */
export const useTestSecret = (): UseMutationResult<SecretView, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    mutationFn: async (id) => request<SecretView>('POST', `/secrets/${id}/test`),
    onSuccess: (secret) => {
      swapSecret(client, secret);
      refreshLog();
    },
  });
};

export interface ImportItem {
  readonly envName: string;
  readonly value: string;
  readonly policy: 'create' | 'replace';
  readonly name?: string;
  /** On a create, the variable's kind (false when left out); on a replace, left out keeps it. */
  readonly plain?: boolean;
}

/** Imports the ticked variables into one project; each item answers on its own. */
export const useImportSecrets = (): UseMutationResult<
  Array<SecretImportResult>,
  ApiError,
  { readonly projectId: number; readonly items: ReadonlyArray<ImportItem> }
> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    ...forgetVariables,
    mutationFn: async (body) =>
      (await request<{ results: Array<SecretImportResult> }>('POST', '/secrets/import', body))
        .results,
    onSuccess: (results) => {
      for (const result of results) {
        if (result.status !== 'rejected') {
          swapSecret(client, result.secret);
        }
      }
      refreshLog();
    },
  });
};

export interface AccountCreateInput {
  readonly name: string;
  readonly token?: string;
  readonly makeDefault: boolean;
}

export const useCreateAccount = (): UseMutationResult<
  AccountView,
  ApiError,
  AccountCreateInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  const refreshMeters = usePlanMeterRefresh();
  return useMutation({
    ...forgetVariables,
    mutationFn: async (input) => request<AccountView>('POST', '/accounts', input),
    onSuccess: (account) => {
      swapAccount(client, account);
      refreshLog();
      refreshMeters();
    },
  });
};

export interface AccountPatchInput {
  readonly id: number;
  readonly name?: string;
  readonly makeDefault?: true;
  readonly projectIds?: ReadonlyArray<number>;
  readonly token?: string;
}

export const useUpdateAccount = (): UseMutationResult<AccountView, ApiError, AccountPatchInput> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  const refreshMeters = usePlanMeterRefresh();
  return useMutation({
    ...forgetVariables,
    mutationFn: async ({ id, ...patch }) => request<AccountView>('PATCH', `/accounts/${id}`, patch),
    onSuccess: (account) => {
      swapAccount(client, account);
      refreshLog();
      refreshMeters();
    },
  });
};

/** Deletes an account; one in use is refused with 409 and every reason (`reasonsOf`). */
export const useDeleteAccount = (): UseMutationResult<undefined, ApiError, AccountView> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  const refreshMeters = usePlanMeterRefresh();
  return useMutation({
    mutationFn: async (account) => request<undefined>('DELETE', `/accounts/${account.id}`),
    onSuccess: (_answer, account) => {
      dropAccount(client, account);
      refreshLog();
      refreshMeters();
    },
  });
};

/**
 * Removes an account's token and keeps the account (DELETE /accounts/:id/token): it answers the
 * account needing a token, and every session on it fails its next turn until one is added.
 */
export const useRemoveAccountToken = (): UseMutationResult<AccountView, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  const refreshMeters = usePlanMeterRefresh();
  return useMutation({
    mutationFn: async (id) => request<AccountView>('DELETE', `/accounts/${id}/token`),
    onSuccess: (account) => {
      swapAccount(client, account);
      refreshLog();
      // the plan figures went with the token
      refreshMeters();
    },
  });
};

/** Runs one tiny real turn on the account's token; the answer carries the result and its time. */
export const useTestAccount = (): UseMutationResult<AccountView, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    mutationFn: async (id) => request<AccountView>('POST', `/accounts/${id}/test`),
    onSuccess: (account) => {
      swapAccount(client, account);
      refreshLog();
    },
  });
};

/** The account one project runs on (PUT /projects/:id/account); null follows the default. */
export const useAssignProjectAccount = (): UseMutationResult<
  Project,
  ApiError,
  { readonly projectId: number; readonly accountId: number | null }
> => {
  const request = useRequest();
  const client = useQueryClient();
  const refreshLog = useLogRefresh();
  return useMutation({
    mutationFn: async ({ projectId, accountId }) => {
      // the hub answers the stored row, its owner included; the client's rows leave it out
      const { userId: _owner, ...project } = await request<Project & { userId?: number }>(
        'PUT',
        `/projects/${projectId}/account`,
        { accountId },
      );
      return project;
    },
    onSuccess: (project) => {
      swapProjectAccount(client, project);
      refreshLog();
    },
  });
};

/** The reasons a 409 refusal carries, each a sentence; empty for any other failure. */
export const reasonsOf = (error: ApiError | null): ReadonlyArray<string> => {
  if (error?.status !== 409) {
    return [];
  }
  const body = error.body as { reasons?: unknown } | null | undefined;
  return Array.isArray(body?.reasons)
    ? body.reasons.filter((reason): reason is string => typeof reason === 'string')
    : [];
};
