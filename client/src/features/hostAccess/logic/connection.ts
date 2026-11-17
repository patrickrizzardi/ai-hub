import type { ServerConnectionFailureKind } from '@shared/validation/Server';

import type { KeyConnection } from '../api/types';

/** The bold name of each way a login fails; the hub's own message, written to be shown, follows it. */
export const failureNames: Readonly<Record<ServerConnectionFailureKind, string>> = {
  refused: 'Login refused',
  unreachable: 'Server unreachable',
  timeout: 'No answer in time',
  hostKeyChanged: 'Host key changed',
  blockedAddress: 'Address blocked',
  notConfigured: 'Not set up for a login',
};

/** What the dialog shows for a login that worked: "Connected as deploy (uid 1001)". */
export const connectedLine = (sshUser: string, uid: number): string =>
  `Connected as ${sshUser} (uid ${uid})`;

/** True for a login that worked as uid 0: advice only, it never blocks. */
export const isRootLogin = (connection: KeyConnection): boolean => connection.ok && connection.root;
