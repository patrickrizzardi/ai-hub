import { useSignedInUser } from './AuthGate';
import { useSignOut } from './api/session';

/** What the top bar's account menu shows and does (app/TopBar.tsx TopBarAccount). */
export interface AccountMenuState {
  readonly name: string;
  readonly email: string;
  readonly signingOut: boolean;
  readonly onSignOut: () => void;
}

/**
 * The signed-in user for the account menu, and its Sign out, which is the Account page's: the same
 * request, and the gate then empties the app and lands on sign-in. A second choice while one waits
 * does nothing.
 */
export const useAccountMenu = (): AccountMenuState => {
  const user = useSignedInUser();
  const signOut = useSignOut();
  return {
    name: user.name,
    email: user.email,
    signingOut: signOut.isPending,
    onSignOut: () => {
      if (!signOut.isPending) {
        signOut.mutate();
      }
    },
  };
};
