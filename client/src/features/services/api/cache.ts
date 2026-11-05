import type { QueryClient } from '@tanstack/react-query';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  ServiceInstanceView,
  ServiceSettingsView,
  ServicesView,
} from '@shared/validation/Services';

import { isSameOrLater, removeRow, upsertLatestRow } from '../../library/api/cache';

/** Every key the services screens cache under; one place, so a swap and a fetch never disagree. */
export const serviceKeys = {
  all: ['services'] as const,
  /** The idle timeout and every catalog service (GET /services). */
  settings: ['services', 'settings'] as const,
  /** Every instance, oldest first (GET /service-instances). */
  instances: ['services', 'instances'] as const,
  /** Every attachment of every project the user owns (GET /service-attachments). */
  attachments: ['services', 'attachments'] as const,
};

/** The hub-wide settings the hub answered or pushed, kept only when newer than the held copy. */
export const swapServicesView = (client: QueryClient, view: ServicesView): void => {
  client.setQueryData<ServicesView>(serviceKeys.settings, (held) =>
    held === undefined || isSameOrLater(held, view) ? view : held,
  );
};

/**
 * One service's settings, swapped into its card. A service never changed has no `updatedAt`, so a
 * view with one replaces it, and of two dated views the later wins.
 */
export const swapServiceSettings = (client: QueryClient, setting: ServiceSettingsView): void => {
  client.setQueryData<ServicesView>(serviceKeys.settings, (held) => {
    if (held === undefined) {
      return undefined;
    }
    return {
      ...held,
      services: held.services.map((service) => {
        if (service.service !== setting.service) {
          return service;
        }
        const newer =
          service.updatedAt === null ||
          setting.updatedAt === null ||
          Date.parse(setting.updatedAt) >= Date.parse(service.updatedAt);
        return newer ? setting : service;
      }),
    };
  });
};

/** An instance the hub answered (a start, stop or wipe) or pushed, into the list and its attachments. */
export const swapInstance = (client: QueryClient, instance: ServiceInstanceView): void => {
  client.setQueryData<Array<ServiceInstanceView>>(serviceKeys.instances, (list) =>
    upsertLatestRow(list, instance),
  );
  client.setQueryData<Array<AttachmentView>>(serviceKeys.attachments, (list) =>
    list?.map((attachment) =>
      attachment.instance.id === instance.id && isSameOrLater(attachment.instance, instance)
        ? { ...attachment, instance }
        : attachment,
    ),
  );
};

/** An instance removed with the last attachment of its per-project service. */
export const dropInstance = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<ServiceInstanceView>>(serviceKeys.instances, (list) =>
    removeRow(list, id),
  );
};

/** An attachment made, edited or pushed; its instance comes with it and lands in the list too. */
export const swapAttachment = (client: QueryClient, attachment: AttachmentView): void => {
  client.setQueryData<Array<AttachmentView>>(serviceKeys.attachments, (list) =>
    upsertLatestRow(list, attachment),
  );
  swapInstance(client, attachment.instance);
};

export const dropAttachment = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<AttachmentView>>(serviceKeys.attachments, (list) =>
    removeRow(list, id),
  );
};
