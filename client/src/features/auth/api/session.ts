import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';

import type {
  AuthResponse,
  AuthUser,
  ChangePassword,
  Login,
  Signup,
} from '@shared/validation/Auth';

import { ApiError, useRequest } from '../../library/api/http';

/*
 * Who is signed in, the three writes that change it, and the password change, which does not
 * (server/transport/http/auth.ts). The hub
 * keeps the session in an HttpOnly cookie, so the browser never holds a token: GET /auth/me answers
 * with the user, or 401 when the cookie names no live session. Each write only sets the answer to
 * "who is signed in"; the sign-in gate (AuthGate.tsx forgetOnIdentityChange) empties everything
 * else the app holds whenever that answer names someone new, whichever way it changed.
 */

export const meKey = ['auth', 'me'] as const;

/**
 * Set by a sign-out the user asked for, before "nobody" becomes the answer, so the gate sends them
 * to sign-in with no way back to the page they signed out from: the next sign-in, maybe someone
 * else's, lands on the front page. The gate (AuthGate.tsx SignInLine) provides it and clears it at
 * the next sign-in; with no provider, a sign-out marks nothing.
 */
export const SignOutIntent = createContext<{ current: boolean } | null>(null);

/** How long the hub has to say who is signed in before the gate shows "Cannot reach the hub". */
const ME_TIMEOUT_MS = 10_000;

/**
 * The signed-in user, null when nobody is, and pending until the hub first answers. A failure that
 * is not a 401 (the hub is unreachable, or silent for ME_TIMEOUT_MS) is an error, and keeps the
 * last answer while it lasts.
 */
export const useMe = (): UseQueryResult<AuthUser | null, ApiError | Error> => {
  const request = useRequest();
  return useQuery<AuthUser | null, ApiError | Error>({
    queryKey: meKey,
    queryFn: async () => {
      try {
        return (
          await request<AuthResponse>('GET', '/auth/me', undefined, {
            signal: AbortSignal.timeout(ME_TIMEOUT_MS),
          })
        ).user;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return null;
        }
        throw error;
      }
    },
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

/**
 * Makes `answer` the answer to "who is signed in". A re-ask still out (a refetch on focus) was asked
 * before this change and would overwrite it when it lands, so it is cancelled first.
 */
const useSetMe = (): ((answer: AuthUser | null) => Promise<void>) => {
  const client = useQueryClient();
  return async (answer) => {
    await client.cancelQueries({ queryKey: meKey });
    client.setQueryData(meKey, answer);
  };
};

/*
 * A sign-in, a sign-up or a password change carries a password, and TanStack Query keeps a finished mutation, its
 * variables included, for five minutes by default; with 0 it leaves the cache as its page unmounts
 * (and the gate drops it sooner, on the identity change a success makes).
 */
const forgetPassword = { gcTime: 0 } as const;

export const useSignIn = (): UseMutationResult<AuthUser, ApiError | Error, Login> => {
  const request = useRequest();
  const signedIn = useSetMe();
  return useMutation({
    mutationFn: async (body: Login) =>
      (await request<AuthResponse>('POST', '/auth/login', body)).user,
    onSuccess: signedIn,
    ...forgetPassword,
  });
};

export const useSignUp = (): UseMutationResult<AuthUser, ApiError | Error, Signup> => {
  const request = useRequest();
  const signedIn = useSetMe();
  return useMutation({
    mutationFn: async (body: Signup) =>
      (await request<AuthResponse>('POST', '/auth/signup', body)).user,
    onSuccess: signedIn,
    ...forgetPassword,
  });
};

/**
 * Changes the signed-in user's password. The hub signs out every other browser of theirs and keeps
 * this one, so who is signed in does not change and nothing else in the cache does either.
 */
export const useChangePassword = (): UseMutationResult<void, ApiError | Error, ChangePassword> => {
  const request = useRequest();
  return useMutation({
    mutationFn: async (body: ChangePassword) => {
      await request<undefined>('POST', '/auth/password', body);
    },
    ...forgetPassword,
  });
};

/**
 * Ends this browser's session. The hub closes the session's sockets itself; "nobody" becomes the
 * answer, and the gate empties what the signed-out user saw.
 */
export const useSignOut = (): UseMutationResult<void, ApiError | Error, void> => {
  const request = useRequest();
  const setMe = useSetMe();
  const intent = useContext(SignOutIntent);
  return useMutation({
    mutationFn: async () => {
      try {
        await request<undefined>('POST', '/auth/logout');
      } catch (error) {
        // a session that already ended is as signed out as this would make it
        if (!(error instanceof ApiError && error.status === 401)) {
          throw error;
        }
      }
    },
    onSuccess: async () => {
      if (intent !== null) {
        intent.current = true;
      }
      await setMe(null);
    },
  });
};
