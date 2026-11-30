import { createAttachments } from './attachments';
import type { Attachments } from './attachments';
import { createDaemon } from './daemon';
import type { Daemon } from './daemon';
import { createInstances } from './instances';
import type { Instances, InstancesOptions } from './instances';
import { createProjectTools } from './projectTools';
import type { ProjectTools, ProjectToolsOptions } from './projectTools';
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

// How long the resource sampler waits for the daemon's answer to one stats call: well inside its 5 s
// cycle, so a daemon that hangs costs the cycle its services' figures and not the cycle itself.
const STATS_CALL_TIMEOUT_MS = 4000;

let statsClient: Daemon | null = null;
let instances: Instances | null = null;
let attachments: Attachments | null = null;
let runtime: RuntimeEnvs | null = null;
let projectTools: ProjectTools | null = null;
let catalog: Registry = registry;
let timing: Pick<InstancesOptions, 'clock' | 'pollMs' | 'startTimeoutMs' | 'recoveryReportMs'> = {};
let toolClock: ProjectToolsOptions['clock'] = undefined;

// The daemon client the resource sampler reads container stats through (modules/resourceUsage),
// over the same socket with a deadline of its own; made on first use.
export const statsDaemon = (): Daemon => {
  statsClient ??= createDaemon(Bun.env['SERVICES_SOCKET'] ?? '/services-sock/docker.sock', {
    callTimeoutMs: STATS_CALL_TIMEOUT_MS,
  });
  return statsClient;
};

export const serviceInstances = (): Instances => {
  instances ??= createInstances({
    daemon: createDaemon(Bun.env['SERVICES_SOCKET'] ?? '/services-sock/docker.sock'),
    registry: catalog,
    host: Bun.env['SERVICES_HOST'] ?? 'services-host',
    ...timing,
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

// What the hub tools services_status and services_start work with (projectTools.ts), over the one
// Attachments.
export const serviceProjectTools = (): ProjectTools => {
  projectTools ??= createProjectTools(
    serviceAttachments(),
    toolClock === undefined ? {} : { clock: toolClock },
  );
  return projectTools;
};

/*
 * For a test that drives the routes with service definitions of its own (the suite has no MySQL or
 * Dragonfly to provision on): the catalog the four above are made with, and optionally the clock
 * and health-poll interval, so a test can hold a start in its poll and let it go without waiting on
 * a real timer, and `toolClock`, which the hub tools' cooldown after a failed start reads. Called
 * before any of them is first used; a later call is refused, since they would keep what they were
 * made with.
 */
export const useServiceCatalog = (
  next: Registry,
  using: Pick<InstancesOptions, 'clock' | 'pollMs' | 'startTimeoutMs' | 'recoveryReportMs'> & {
    toolClock?: ProjectToolsOptions['clock'];
  } = {},
): void => {
  if (instances !== null) throw new Error('The services module is already in use');
  catalog = next;
  const { toolClock: hubTools, ...instanceTiming } = using;
  timing = instanceTiming;
  toolClock = hubTools;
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
