import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

import { Banner } from '../inbox/components/DetailParts';
import { ApiError } from '../library/api/http';
import { useSignedInUser } from './AuthGate';
import { useSignOut } from './api/session';
import { PasswordCard } from './components/PasswordCard';
import { UNREACHABLE } from './logic/refusal';

/*
 * Settings › Account (docs/mockups/login.html, state 6; docs/mockups/account.html, states 3 to 9):
 * who is signed in, read-only, Sign out, and the Password card that changes the password. Signing
 * out ends this browser's session, and the gate empties everything the app holds and lands on
 * sign-in, with no way back here for the next sign-in; the shell's sockets close as the shell
 * unmounts.
 */

const Row = ({ term, value }: { readonly term: string; readonly value: string }): ReactElement => (
  <div className="grid grid-cols-[140px_minmax(0,1fr)] items-baseline gap-x-6 gap-y-1 px-4 py-3.5 not-first:border-t not-first:border-line max-[760px]:grid-cols-1">
    <dt className="text-ui leading-normal text-dim">{term}</dt>
    <dd className="m-0 text-body leading-normal [overflow-wrap:anywhere] text-fg">{value}</dd>
  </div>
);

export const AccountPage = (): ReactElement => {
  const user = useSignedInUser();
  const signOut = useSignOut();
  const failed = signOut.error;

  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-3.5 px-4 pt-5 pb-10 sm:gap-4 sm:px-8 sm:pt-7 sm:pb-16">
      <header className="flex flex-col gap-1.5">
        <h1 className="m-0 text-title font-semibold">Account</h1>
        <p className="m-0 text-ui leading-normal text-dim">Your sign-in to this hub.</p>
      </header>
      <section
        aria-label="Your account"
        className="max-w-[640px] rounded-control border border-line bg-panel"
      >
        <dl className="m-0">
          <Row term="Name" value={user.name} />
          <Row term="Email" value={user.email} />
        </dl>
        {failed === null ? null : (
          <div className="border-t border-line px-4 py-3">
            <Banner tone="crit" role="alert">
              {failed instanceof ApiError ? failed.message : UNREACHABLE}
            </Banner>
          </div>
        )}
        <div className="flex justify-end border-t border-line px-4 py-3">
          <Button
            variant="secondary"
            size="sm"
            aria-disabled={signOut.isPending}
            onClick={() => {
              if (!signOut.isPending) {
                signOut.mutate();
              }
            }}
            className="px-3 py-[7px]"
          >
            {signOut.isPending ? 'Signing out…' : 'Sign out'}
          </Button>
        </div>
      </section>
      <PasswordCard />
    </div>
  );
};
