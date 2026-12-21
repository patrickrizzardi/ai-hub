import type { RouteObject } from 'react-router';

import { RequireSignIn, SignedOutOnly, SignInLine } from './AuthGate';
import { SignInPage } from './SignInPage';

/**
 * The app's routes split at the sign-in line: /signin for a signed-out visit, and
 * `app` (the shell and every page in it) behind the gate, which sends a signed-out visit to /signin
 * and back where it was headed after. Both sides sit under SignInLine, which empties the app's
 * memory whenever who is signed in changes.
 */
export const withSignIn = (app: RouteObject): Array<RouteObject> => [
  {
    element: <SignInLine />,
    children: [
      {
        element: <SignedOutOnly />,
        children: [{ path: 'signin', element: <SignInPage /> }],
      },
      { element: <RequireSignIn />, children: [app] },
    ],
  },
];
