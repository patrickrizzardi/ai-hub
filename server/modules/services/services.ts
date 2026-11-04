import { createDaemon } from './daemon';
import { createInstances } from './instances';
import type { Instances } from './instances';
import { registry } from './registry';

/*
 * The hub's one Instances (instances.ts), over the daemon at SERVICES_SOCKET with the catalog in
 * registry.ts, made on first use so a process that never touches services never reads the
 * variables. compose.yml sets both: the socket in the services_sock volume, and services-host as
 * the host the daemon publishes ports on.
 */

let instances: Instances | null = null;

export const serviceInstances = (): Instances => {
  instances ??= createInstances({
    daemon: createDaemon(Bun.env['SERVICES_SOCKET'] ?? '/services-sock/docker.sock'),
    registry,
    host: Bun.env['SERVICES_HOST'] ?? 'services-host',
  });
  return instances;
};

/*
 * On the hub's start: adopts the service containers that are running, starts their idle timers,
 * and marks stopped the rows whose containers are gone (instances.ts reconcile). It never stops the
 * hub: a daemon that does not answer is logged, and its instances read failed until they start.
 */
export const startServicesReconcile = (): void => {
  serviceInstances()
    .reconcile()
    .catch((error: unknown) => {
      console.error('Reconciling the service instances failed', error);
    });
};
