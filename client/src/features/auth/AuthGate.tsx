import type { QueryClient } from '@tanstack/react-query';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { Navigate, Outlet, useLocation, useMatches } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { inBackground } from '@/lib/background';
import type { AuthUser } from '@shared/validation/Auth';

import { ApiError, TransportProvider, useTransport } from '../library/api/http';
import { meKey, SignOutIntent, useMe } from './api/session';

/*
 * The two sides of the sign-in line. RequireSignIn wraps every page of the app shell: it renders
 * them only once the hub says someone is signed in, so no shell socket or query runs signed out.
 * SignedOutOnly wraps the sign-in and sign-up pages, which a signed-in visit skips. SignInLine sits
 * above both and empties the app's memory whenever who is signed in changes.
 */

const SignedInUser = createContext<AuthUser | null>(null);

/**
 * Makes `user` the signed-in user for everything under it. RequireSignIn sets it from the hub's
 * answer; a test that mounts the shell without the gate sets it itself.
 */
export const SignedInAs = ({
  user,
  children,
}: {
  readonly user: AuthUser;
  readonly children: ReactNode;
}): ReactElement => <SignedInUser.Provider value={user}>{children}</SignedInUser.Provider>;

/** The signed-in user, for a component under RequireSignIn. */
export const useSignedInUser = (): AuthUser => {
  const user = useContext(SignedInUser);
  if (user === null) {
    throw new Error('useSignedInUser is only for pages under RequireSignIn');
  }
  return user;
};

/** Where a signed-out visit was headed, carried to the sign-in page in the location's state. */
export interface HeadedFor {
  readonly from?: string;
}

const APP_ORIGIN = 'http://app.invalid';
// a control character or a backslash, which browsers strip or read as a slash
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE_IN_PATH = /[\u0000-\u001f\u007f\\]/;

/**
 * The in-app address a sign-in returns to: a path the gate stored, or the app's front page. Only a
 * path that stays on this origin once a browser reads it counts: `//host` leaves it. A path with a
 * backslash or a control character is refused outright: browsers read a backslash as a slash and
 * drop tabs and newlines, so `/./\t/host` passes a URL check here and still leaves once the router
 * drops its dot segment and the browser its tab.
 */
export const returnPath = (state: unknown): string => {
  const from = (state as HeadedFor | null)?.from;
  if (typeof from !== 'string' || !from.startsWith('/') || UNSAFE_IN_PATH.test(from)) {
    return '/';
  }
  try {
    return new URL(from, APP_ORIGIN).origin === APP_ORIGIN ? from : '/';
  } catch {
    return '/';
  }
};

/** What shows while the hub has not yet said who is signed in: the bare work-area colour. */
const Waiting = (): ReactElement => <div aria-busy="true" className="h-full bg-region" />;

const TOO_MANY_REQUESTS_STATUS = 429;

/** What the gate says when the hub's answer to "who is signed in" did not come: silent, or throttling. */
const unknownIdentityWords = (
  error: unknown,
): { readonly title: string; readonly description: string } =>
  error instanceof ApiError && error.status === TOO_MANY_REQUESTS_STATUS
    ? {
        title: 'The hub is busy',
        description:
          'The hub is up but is answering too many requests right now, so it is not known who is signed in. Wait a moment, then try again.',
      }
    : {
        title: 'Cannot reach the hub',
        description: 'The hub did not answer, so it is not known who is signed in.',
      };

const Unreachable = ({
  error,
  busy,
  onRetry,
}: {
  readonly error: unknown;
  readonly busy: boolean;
  readonly onRetry: () => void;
}): ReactElement => {
  const { title, description } = unknownIdentityWords(error);
  return (
    <EmptyState
      className="h-full bg-region"
      title={title}
      description={description}
      action={
        <Button
          aria-disabled={busy}
          onClick={() => {
            if (!busy) {
              onRetry();
            }
          }}
        >
          {busy ? 'Trying again…' : 'Try again'}
        </Button>
      }
    />
  );
};

/** Who an answer to "who is signed in" names: a user's id, nobody (null), or not known yet. */
const identityOf = (answer: AuthUser | null | undefined): number | null | undefined =>
  answer === undefined || answer === null ? answer : answer.id;

/**
 * Empties the query cache (all but the answer to "who is signed in") and the mutation cache, so
 * nothing one user saw or typed stays in memory for the next, each time that answer names someone
 * other than the last one it named: a sign-in, a sign-up, a sign-out, a session the hub ended, or a
 * re-ask that names another user. It runs as the answer is written, before anything renders with
 * it. The first answer after a load empties nothing: the cache holds nobody's data yet.
 */
const forgetOnIdentityChange = (
  client: QueryClient,
  signOutIntent: { current: boolean },
): (() => void) => {
  const queries = client.getQueryCache();
  const meHash = hashKey(meKey);
  let last = identityOf(client.getQueryData<AuthUser | null>(meKey));
  return queries.subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryHash !== meHash) {
      return;
    }
    const next = identityOf(event.query.state.data as AuthUser | null | undefined);
    if (next === undefined || next === last) {
      return;
    }
    const known = last !== undefined;
    last = next;
    if (next !== null) {
      signOutIntent.current = false;
    }
    if (!known) {
      return;
    }
    for (const query of queries.getAll()) {
      if (query !== event.query) {
        queries.remove(query);
      }
    }
    client.getMutationCache().clear();
  });
};

/** Above both sides of the sign-in line, so it watches every change of who is signed in. */
export const SignInLine = (): ReactElement => {
  const client = useQueryClient();
  const signOutIntent = useRef(false);
  useEffect(() => forgetOnIdentityChange(client, signOutIntent), [client]);
  return (
    <SignOutIntent.Provider value={signOutIntent}>
      <Outlet />
    </SignOutIntent.Provider>
  );
};

export const RequireSignIn = (): ReactElement => {
  const me = useMe();
  const location = useLocation();
  const client = useQueryClient();
  const parent = useTransport();
  const signOutIntent = useContext(SignOutIntent);
  const addressHasNoPage = useMatches().some((match) => match.params['*'] !== undefined);
  // every request and socket under the shell re-asks who is signed in when it meets a 401 or a
  // closed session; a 401 answer to that unmounts the shell and lands on the sign-in page
  const transport = useMemo(
    () => ({
      ...parent,
      onSessionLost: (): void =>
        inBackground(client.refetchQueries({ queryKey: meKey }, { cancelRefetch: false })),
    }),
    [parent, client],
  );

  if (me.data === null) {
    // a session that ended under the page returns there after sign-in; a sign-out does not
    const state: HeadedFor =
      signOutIntent?.current === true || addressHasNoPage
        ? {}
        : { from: `${location.pathname}${location.search}${location.hash}` };
    return <Navigate to="/signin" replace state={state} />;
  }
  if (me.data === undefined) {
    // a retry clears the error while it runs; errorUpdateCount still says the hub failed before
    return me.isError || me.errorUpdateCount > 0 ? (
      <Unreachable
        error={me.error}
        busy={me.isFetching}
        onRetry={() => inBackground(me.refetch())}
      />
    ) : (
      <Waiting />
    );
  }
  // keyed by the user, so a re-ask that names someone else remounts every page instead of keeping
  // the last user's state in them
  return (
    <SignedInAs key={me.data.id} user={me.data}>
      <TransportProvider transport={transport}>
        <Outlet />
      </TransportProvider>
    </SignedInAs>
  );
};

export const SignedOutOnly = (): ReactElement => {
  const me = useMe();
  const location = useLocation();
  // a signed-in visit goes where it was headed, or to the app
  if (me.data !== null && me.data !== undefined) {
    return <Navigate to={returnPath(location.state)} replace />;
  }
  // an unreachable hub still lets the page show, and its submit says so
  return me.data === undefined && !me.isError ? <Waiting /> : <Outlet />;
};
