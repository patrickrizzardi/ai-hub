/*
 * Leases and idle timers (docs/services.md, "Instances, leases and the one door"), for instances.ts.
 * Process memory: the hub is one process, the leases belong to running sessions and open terminals,
 * which a hub restart ends, and reconcile starts the timers again for what is still running.
 *
 * A lease lives leaseTtlMs from its last heartbeat; one that misses expires. When an instance's last
 * lease ends (released or expired), or startIdle is asked for an instance no lease holds, its idle
 * timer starts for the idle timeout; when it runs out with still no lease, onIdle runs (instances.ts
 * stops the instance). A new lease cancels the timer. A timeout of 0 starts no timer. Every change
 * to an instance's leases or timer calls onChange, so its row can be pushed.
 */

export interface Clock {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle);
  },
};

export interface Lease {
  id: string;
  instanceId: number;
  // renews the lease for another leaseTtlMs; false once it has expired or been released
  heartbeat: () => boolean;
  release: () => void;
}

export interface KeeperOptions {
  clock: Clock;
  leaseTtlMs: number;
  // the idle timeout in minutes, read on every timer start; 0 starts none
  idleMinutes: () => Promise<number>;
  onIdle: (instanceId: number) => void;
  onChange: (instanceId: number) => void;
}

export interface Keeper {
  acquire: (instanceId: number, holder: string) => Lease;
  count: (instanceId: number) => number;
  // when the instance's idle timer runs out, in ms since the epoch, or null when none runs
  idleStopAt: (instanceId: number) => number | null;
  startIdle: (instanceId: number) => Promise<void>;
  cancelIdle: (instanceId: number) => void;
  close: () => void;
}

type Timer = ReturnType<typeof setTimeout>;

export const createKeeper = (options: KeeperOptions): Keeper => {
  const { clock, leaseTtlMs } = options;
  const leases = new Map<string, { instanceId: number; timer: Timer }>();
  const idle = new Map<number, { timer: Timer; stopAt: number }>();

  const count = (instanceId: number): number =>
    [...leases.values()].filter((lease) => lease.instanceId === instanceId).length;

  const cancelIdle = (instanceId: number): void => {
    const found = idle.get(instanceId);
    if (found === undefined) return;
    clock.clearTimeout(found.timer);
    idle.delete(instanceId);
  };

  const startIdle = async (instanceId: number): Promise<void> => {
    cancelIdle(instanceId);
    if (count(instanceId) > 0) return;
    const minutes = await options.idleMinutes();
    // a lease taken, or another timer started, while the setting was read
    if (minutes === 0 || count(instanceId) > 0 || idle.has(instanceId)) return;
    const ms = minutes * 60_000;
    const timer = clock.setTimeout(() => {
      idle.delete(instanceId);
      if (count(instanceId) === 0) options.onIdle(instanceId);
    }, ms);
    idle.set(instanceId, { timer, stopAt: clock.now() + ms });
    options.onChange(instanceId);
  };

  const acquire: Keeper['acquire'] = (instanceId, holder) => {
    const id = `${holder}:${crypto.randomUUID()}`;
    const end = (): void => {
      if (!leases.delete(id)) return;
      options.onChange(instanceId);
      if (count(instanceId) === 0) {
        startIdle(instanceId).catch((error: unknown) => {
          console.error(`Starting the idle timer of service instance ${instanceId} failed`, error);
        });
      }
    };
    leases.set(id, { instanceId, timer: clock.setTimeout(end, leaseTtlMs) });
    cancelIdle(instanceId);
    options.onChange(instanceId);
    return {
      id,
      instanceId,
      heartbeat: () => {
        const lease = leases.get(id);
        if (lease === undefined) return false;
        clock.clearTimeout(lease.timer);
        lease.timer = clock.setTimeout(end, leaseTtlMs);
        return true;
      },
      release: () => {
        const lease = leases.get(id);
        if (lease === undefined) return;
        clock.clearTimeout(lease.timer);
        end();
      },
    };
  };

  return {
    acquire,
    count,
    idleStopAt: (instanceId) => idle.get(instanceId)?.stopAt ?? null,
    startIdle,
    cancelIdle,
    close: () => {
      for (const { timer } of idle.values()) clock.clearTimeout(timer);
      for (const { timer } of leases.values()) clock.clearTimeout(timer);
      idle.clear();
      leases.clear();
    },
  };
};
