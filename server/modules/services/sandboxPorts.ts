import { PROXY_PORT } from '../sandbox/egress';
import type { ServiceRoute } from '../sandbox/egress';
import { ServicesError } from './errors';

/*
 * Where a launch's services listen inside the sandbox, and what the sandbox may dial for them
 * (docs/services.md, "The sandbox's network").
 *
 * allocateSandboxPorts picks one port per instance for one launch, from SANDBOX_PORTS (1024 up: the
 * relay holds no capability to bind lower), never the egress proxy's (3128) and never one twice.
 * Each instance asks for the port its service listens on by default (5432, 3306, 6379), so a
 * project's own configuration and the Credentials tab's preview read as they usually would, and
 * gets it unless an earlier instance of the same launch took it; then it gets the lowest free port.
 * The wants are taken in the order given, so the same attachments give the same ports on every
 * launch, and a port stays the instance's for the whole launch.
 *
 * checkRoute is the allow-list the sandbox does not apply: a route's target must be the configured
 * services host and a port inside the range instance ports are taken from. A route built from a row
 * that says otherwise (a changed host, a port written around the allocator) is refused here, so
 * the agent can never be pointed at the hub, the compose services or the host.
 */

export const SANDBOX_PORTS = { min: 1024, max: 65_535 } as const;

export interface PortWant {
  instanceId: number;
  // the port the service listens on by default
  preferred: number;
}

export const allocateSandboxPorts = (wants: ReadonlyArray<PortWant>): Map<number, number> => {
  const used = new Set<number>([PROXY_PORT]);
  const ports = new Map<number, number>();
  const free = (port: number): boolean =>
    port >= SANDBOX_PORTS.min && port <= SANDBOX_PORTS.max && !used.has(port);
  for (const { instanceId, preferred } of wants) {
    if (ports.has(instanceId)) continue;
    let port = free(preferred) ? preferred : SANDBOX_PORTS.min;
    while (!free(port)) {
      port += 1;
      if (port > SANDBOX_PORTS.max) {
        throw new ServicesError('A launch has more services than sandbox ports', 'conflict');
      }
    }
    used.add(port);
    ports.set(instanceId, port);
  }
  return ports;
};

export const checkRoute = (
  route: ServiceRoute,
  allowed: { host: string; portRange: { min: number; max: number } },
): ServiceRoute => {
  const { host, port } = route.target;
  if (
    host !== allowed.host ||
    !Number.isInteger(port) ||
    port < allowed.portRange.min ||
    port > allowed.portRange.max
  ) {
    throw new ServicesError(
      `A service route to ${host}:${port} is not a services instance (${allowed.host}, ports ${allowed.portRange.min}-${allowed.portRange.max})`,
      'conflict',
    );
  }
  if (
    !Number.isInteger(route.sandboxPort) ||
    route.sandboxPort < SANDBOX_PORTS.min ||
    route.sandboxPort > SANDBOX_PORTS.max ||
    route.sandboxPort === PROXY_PORT
  ) {
    throw new ServicesError(
      `Sandbox port ${route.sandboxPort} is not one a service may take`,
      'conflict',
    );
  }
  return route;
};
