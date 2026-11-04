import type ServiceInstance from '../../database/models/ServiceInstance';
import type { ContainerState, Daemon } from './daemon';
import { generatePassword } from './definition';
import type { AdminTarget, ServiceDefinition } from './definition';
import { ServicesError } from './errors';
import type { Clock } from './keeper';

/*
 * An instance's container and volume in the services daemon, for instances.ts: their names, which
 * come from the row's containerKey so a container left from an earlier database is never taken for
 * a new row's; making them; waiting for the health check; and the admin connection, whose password
 * lives only in the container's environment (definition.ts).
 */

export const CONTAINER_LABEL = 'ai-hub.service-instance';

export const containerName = (row: ServiceInstance): string =>
  `hub-svc-${row.service}-${row.containerKey}`;

export const volumeName = (row: ServiceInstance): string => `${containerName(row)}-data`;

// Running and healthy, or running with no health check to wait for.
export const isUp = (container: ContainerState | null): boolean =>
  container !== null &&
  container.status === 'running' &&
  (container.health === 'healthy' || container.health === 'none');

export const createServiceContainer = async (
  daemon: Daemon,
  row: ServiceInstance,
  definition: ServiceDefinition,
  { image, stopTimeoutSeconds }: { image: string; stopTimeoutSeconds: number },
): Promise<void> => {
  const labels = { [CONTAINER_LABEL]: row.containerKey, 'ai-hub.service': row.service };
  await daemon.createVolume(volumeName(row), labels);
  await daemon.createContainer({
    name: containerName(row),
    image,
    env: { [definition.adminPasswordEnv]: generatePassword() },
    cmd: definition.command(definition.memoryMb),
    labels,
    containerPort: definition.containerPort,
    hostPort: row.port,
    volume: { name: volumeName(row), path: definition.dataPath(row.version) },
    healthcheck: definition.healthcheck,
    stopTimeoutSeconds,
  });
};

const sleep = async (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => {
    clock.setTimeout(resolve, ms);
  });

// Waits for the container's health check; throws saying why when it fails or runs out of time.
export const waitHealthy = async (
  daemon: Daemon,
  name: string,
  timing: { clock: Clock; timeoutMs: number; pollMs: number },
): Promise<ContainerState> => {
  const deadline = timing.clock.now() + timing.timeoutMs;
  for (;;) {
    const container = await daemon.inspectContainer(name);
    if (container === null) throw new Error('Its container is gone');
    if (container.status === 'running' && container.health === 'healthy') return container;
    if (container.health === 'unhealthy') throw new Error('Its health check failed');
    if (container.status === 'exited' || container.status === 'dead') {
      throw new Error('Its container exited');
    }
    if (container.status === 'restarting') throw new Error('Its container keeps restarting');
    if (timing.clock.now() >= deadline) {
      throw new Error(`It was not healthy after ${Math.round(timing.timeoutMs / 1000)} s`);
    }
    await sleep(timing.clock, timing.pollMs);
  }
};

export const adminTargetOf = (
  row: ServiceInstance,
  definition: ServiceDefinition,
  container: ContainerState,
  host: string,
): AdminTarget => {
  const password = container.env[definition.adminPasswordEnv];
  if (password === undefined || password === '') {
    throw new ServicesError(
      `The ${definition.label} ${row.version} container has no admin password`,
      'conflict',
    );
  }
  return { host, port: row.port, user: definition.adminUser, password, version: row.version };
};
