import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import {
  dropAttachment,
  dropInstance,
  serviceKeys,
  swapAttachment,
  swapInstance,
  swapServicesView,
  swapServiceSettings,
} from './cache';

/**
 * Keeps the services live on every page (the app shell holds it, so the Settings sidebar's failed
 * count moves too): a pushed instance (a start, stop or wipe ending, a lease taken, an idle stop)
 * lands in the list and in each attachment on it; pushed settings land on their card or on the idle
 * timeout; a pushed attachment and its removal land in the attachments list. Every open after a gap
 * reads them all again over GET.
 */
export const useServicesSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'serviceInstance') {
        swapInstance(client, message.row);
      } else if (message?.kind === 'serviceInstanceRemoved') {
        dropInstance(client, message.row.id);
      } else if (message?.kind === 'serviceSettings') {
        swapServiceSettings(client, message.row);
      } else if (message?.kind === 'services') {
        swapServicesView(client, message.row);
      } else if (message?.kind === 'serviceAttachment') {
        swapAttachment(client, message.row);
      } else if (message?.kind === 'serviceAttachmentRemoved') {
        dropAttachment(client, message.row.id);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: serviceKeys.all }));
      }
    },
  });
};
