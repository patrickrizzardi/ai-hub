/*
 * Leases and idle timers (docs/services.md, "Instances, leases and the one door"), for instances.ts.
 * Process memory: the hub is one process, the leases belong to running sessions (and to terminals,
 * once one is built), which a hub restart ends, and reconcile starts the timers again for what is
 * still running.
 *
 * A lease lives leaseTtlMs from its last heartbeat; one that misses expires. When an instance's last
 * lease ends (released or expired), onLeasesGone runs, and instances.ts starts the idle timer if the
 * instance is running (startIdle). startIdle, for an instance no lease holds, starts its timer for
 * the idle timeout; when it runs out with still no lease, onIdle runs (instances.ts stops the
 * instance, checking again under its lock with stillDue, which turns false once a lease is taken or
 * a timer is started or cancelled after this one ran out: a stop that waited for the lock behind a
 * start that armed a fresh timer is not that timer's to make). A new lease cancels the timer. A
 * timeout of 0 starts no timer, and a timeout that cannot be read is logged and taken as
 * defaultMinutes, so arming a timer
 * never fails the start that asked for it. Every change to an instance's leases or timer calls
 * onChange, so its row can be pushed. After close, nothing starts a timer again.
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

// How long a lease lives from its last heartbeat. A holder beats three times in each lifetime
// (Keeper.hold), so one late beat (a busy event loop) does not let the lease expire under an agent.
export const LEASE_TTL_MS = 90_000;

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
  // the timeout used when idleMinutes throws
  defaultMinutes: number;
  // stillDue: no lease, and no timer started or cancelled since this one ran out
  onIdle: (instanceId: number, stillDue: () => boolean) => void;
  // the last lease on the instance has ended
  onLeasesGone: (instanceId: number) => void;
  onChange: (instanceId: number) => void;
}

// Leases held by one holder on a set of instances, beaten until release (Keeper.hold).
export interface HeldLeases {
  // ends every lease, once; never throws
  release: () => void;
}

export interface Keeper {
  acquire: (instanceId: number, holder: string) => Lease;
  /*
   * A lease on each instance for `holder`, beaten every third of leaseTtlMs from the moment they are
   * taken until release, so a holder that waits (an image pull, a health wait) keeps them. A lease
   * found expired at a beat (an event loop that stalled past its life) is logged and taken again
   * under the same holder: the instance may have armed its idle timer meanwhile, and the new lease
   * cancels it.
   */
  hold: (instanceIds: ReadonlyArray<number>, holder: string) => HeldLeases;
  count: (instanceId: number) => number;
  // who holds the instance's leases, as each acquire named itself, one per lease
  holders: (instanceId: number) => Array<string>;
  // when the instance's idle timer runs out, in ms since the epoch, or null when none runs
  idleStopAt: (instanceId: number) => number | null;
  // never rejects
  startIdle: (instanceId: number) => Promise<void>;
  cancelIdle: (instanceId: number) => void;
  close: () => void;
}

type Timer = ReturnType<typeof setTimeout>;

export const createKeeper = (options: KeeperOptions): Keeper => {
  const { clock, leaseTtlMs } = options;
  const leases = new Map<string, { instanceId: number; holder: string; timer: Timer }>();
  const idle = new Map<number, { timer: Timer; stopAt: number }>();
  // per instance, the generation of the timer being armed or armed now, each a number no other timer
  // had: a timer started takes the next one and a cancel deletes it, so a timer that ran out can
  // tell whether one came after it, and an instance with no timer keeps no entry
  const generations = new Map<number, number>();
  let lastGeneration = 0;
  let closed = false;
  // each open hold's next beat, cleared by its release or by close
  const beats = new Set<() => void>();
  // read through a call: a check after an await must see a close that came during it
  const isClosed = (): boolean => closed;

  const count = (instanceId: number): number =>
    [...leases.values()].filter((lease) => lease.instanceId === instanceId).length;

  const generationOf = (instanceId: number): number | undefined => generations.get(instanceId);

  const cancelIdle = (instanceId: number): void => {
    generations.delete(instanceId);
    const found = idle.get(instanceId);
    if (found === undefined) return;
    clock.clearTimeout(found.timer);
    idle.delete(instanceId);
  };

  const startIdle = async (instanceId: number): Promise<void> => {
    cancelIdle(instanceId);
    if (closed || count(instanceId) > 0) return;
    lastGeneration += 1;
    const generation = lastGeneration;
    generations.set(instanceId, generation);
    const minutes = await options.idleMinutes().catch((error: unknown) => {
      console.error(
        `Reading the services idle timeout failed; service instance ${instanceId} stops after the default ${options.defaultMinutes} minutes`,
        error,
      );
      return options.defaultMinutes;
    });
    // closed, a lease taken, or another timer started or cancelled, while the setting was read
    const moved = generationOf(instanceId) !== generation;
    if (moved) return;
    if (isClosed() || minutes === 0 || count(instanceId) > 0) {
      generations.delete(instanceId);
      return;
    }
    const ms = minutes * 60_000;
    const timer = clock.setTimeout(() => {
      idle.delete(instanceId);
      const stillDue = (): boolean =>
        !isClosed() && count(instanceId) === 0 && generationOf(instanceId) === generation;
      if (stillDue()) options.onIdle(instanceId, stillDue);
    }, ms);
    idle.set(instanceId, { timer, stopAt: clock.now() + ms });
    options.onChange(instanceId);
  };

  const acquire: Keeper['acquire'] = (instanceId, holder) => {
    const id = `${holder}:${crypto.randomUUID()}`;
    const end = (): void => {
      if (!leases.delete(id)) return;
      options.onChange(instanceId);
      if (count(instanceId) === 0) options.onLeasesGone(instanceId);
    };
    leases.set(id, { instanceId, holder, timer: clock.setTimeout(end, leaseTtlMs) });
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

  const hold: Keeper['hold'] = (instanceIds, holder) => {
    let held = instanceIds.map((instanceId) => acquire(instanceId, holder));
    let released = false;
    let timer: Timer | null = null;
    const stopBeat = (): void => {
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    };
    beats.add(stopBeat);
    const beat = (): void => {
      timer = null;
      if (released || closed) return;
      held = held.map((lease) => {
        if (lease.heartbeat()) return lease;
        console.warn(
          `A lease of ${holder} on service instance ${lease.instanceId} had expired; taking it again`,
        );
        return acquire(lease.instanceId, holder);
      });
      timer = clock.setTimeout(beat, leaseTtlMs / 3);
    };
    timer = clock.setTimeout(beat, leaseTtlMs / 3);
    return {
      release: () => {
        if (released) return;
        released = true;
        stopBeat();
        beats.delete(stopBeat);
        for (const lease of held) {
          try {
            lease.release();
          } catch (error) {
            console.error(`Releasing a lease of ${holder} failed`, error);
          }
        }
      },
    };
  };

  return {
    acquire,
    hold,
    count,
    holders: (instanceId) =>
      [...leases.values()]
        .filter((lease) => lease.instanceId === instanceId)
        .map(({ holder }) => holder),
    idleStopAt: (instanceId) => idle.get(instanceId)?.stopAt ?? null,
    startIdle,
    cancelIdle,
    close: () => {
      closed = true;
      for (const stopBeat of beats) stopBeat();
      beats.clear();
      for (const { timer } of idle.values()) clock.clearTimeout(timer);
      for (const { timer } of leases.values()) clock.clearTimeout(timer);
      idle.clear();
      leases.clear();
      generations.clear();
    },
  };
};
