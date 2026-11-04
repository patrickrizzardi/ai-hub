import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { planLimitsKey } from '../../../app/planLimits';
import { libraryKeys } from '../../library/api/cache';
import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { sessionKeys, swapSession } from '../../sessions/api/cache';
import { secretKeys, swapAccount, swapProjectAccount, swapSecret } from './cache';

/**
 * Keeps the secrets, the accounts and what they show live on every page (the app shell holds it):
 * a pushed secret (its fresh lastUsedAt) is swapped into the list and its account; a pushed
 * account (any write to it but a delete) is swapped in with the projects and default it moved, and
 * the top bar's plan meters read their account names again; a pushed
 * project, which an account change moves, lands on the right account card; a pushed session,
 * which a pin or an account change moves, lands in the session lists the account dialog reads its
 * live sessions from. Every open after a gap reads the secrets, the accounts, the projects and the
 * sessions again over GET: the projects too, since each account card's projects are worked out from
 * the projects list and a stale list would overwrite the fresh accounts.
 */
export const useSecretsSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'secret') {
        swapSecret(client, message.row);
      } else if (message?.kind === 'account') {
        swapAccount(client, message.row);
        inBackground(client.invalidateQueries({ queryKey: planLimitsKey }));
      } else if (message?.kind === 'project') {
        swapProjectAccount(client, message.row);
      } else if (message?.kind === 'session') {
        swapSession(client, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: secretKeys.all }));
        inBackground(client.invalidateQueries({ queryKey: libraryKeys.projects }));
        inBackground(client.invalidateQueries({ queryKey: sessionKeys.every }));
      }
    },
  });
};
