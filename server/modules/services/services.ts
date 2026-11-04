import { createAttachments } from './attachments';
import type { Attachments } from './attachments';
import { createDaemon } from './daemon';
import { createInstances } from './instances';
import type { Instances } from './instances';
import { registry } from './registry';
import type { Registry } from './registry';
import { createRuntimeEnv } from './runtimeEnv';
import type { RuntimeEnvs } from './runtimeEnv';

/*
 * The hub's one Instances (instances.ts), over the daemon at SERVICES_SOCKET with the catalog in
 * registry.ts, made on first use so a process that never touches services never reads the
 * variables. compose.yml sets both: the socket in the services_sock volume, and services-host as
 * the host the daemon publishes ports on.
 */

let instances: Instances | null = null;
let attachments: Attachments | null = null;
let runtime: RuntimeEnvs | null = null;
let catalog: Registry = registry;

export const serviceInstances = (): Instances => {
  instances ??= createInstances({
    daemon: createDaemon(Bun.env['SERVICES_SOCKET'] ?? '/services-sock/docker.sock'),
    registry: catalog,
    host: Bun.env['SERVICES_HOST'] ?? 'services-host',
  });
  return instances;
};

// The hub's attachments (attachments.ts), over the one Instances; made on first use, and with it
// the start hook that provisions every attachment of an instance that starts.
export const serviceAttachments = (): Attachments => {
  attachments ??= createAttachments({ instances: serviceInstances(), registry: catalog });
  return attachments;
};

// projectRuntimeEnv and sweepSessionDatabases (runtimeEnv.ts), over the one Attachments.
export const serviceRuntime = (): RuntimeEnvs => {
  runtime ??= createRuntimeEnv(serviceAttachments());
  return runtime;
};

/*
 * For a test that drives the routes with service definitions of its own (the suite has no MySQL or
 * Dragonfly to provision on): the catalog the three above are made with. Called before any of them
 * is first used; a later call is refused, since they would keep the catalog they were made with.
 */
export const useServiceCatalog = (next: Registry): void => {
  if (instances !== null) throw new Error('The services module is already in use');
  catalog = next;
};

/*
 * On the hub's start: adopts the service containers that are running, starts their idle timers,
 * and marks stopped the rows whose containers are gone (reconcile.ts). It never stops the
 * hub: a daemon that does not answer is logged, and its instances read failed until they start.
 */
export const startServicesReconcile = (): void => {
  // the attachments first: their start hook must be registered before reconcile runs the hooks of
  // a container that restarted
  serviceAttachments();
  serviceInstances()
    .reconcile()
    .catch((error: unknown) => {
      console.error('Reconciling the service instances failed', error);
    });
};
