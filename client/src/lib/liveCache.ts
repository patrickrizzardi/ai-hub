import type { QueryClient } from '@tanstack/react-query';

/*
 * The rules every live list shares: a row older than the one held is dropped, and a push that
 * arrives while a list is being read waits for that read's answer, which was built before it.
 * The board's cache and the Inbox's waiting cards both run on these, so a race is closed once.
 */

/**
 * One row, pushed or answered by a write, laid over a list. `keep` says whether the row belongs in
 * the list at all: a row that does not belong takes its older self out. Returns null when nothing
 * changes: the row is older than the one held (its version is lower), or does not belong and is
 * not held.
 */
export const applyVersioned = <Row extends { readonly id: number; readonly version: number }>(
  list: ReadonlyArray<Row>,
  row: Row,
  keep: boolean,
): Array<Row> | null => {
  const held = list.find((one) => one.id === row.id);
  if (held !== undefined && held.version > row.version) {
    return null;
  }
  if (!keep) {
    return held === undefined ? null : list.filter((one) => one.id !== row.id);
  }
  return held === undefined ? [...list, row] : list.map((one) => (one.id === row.id ? row : one));
};

/** The reads of one kind of list that are out right now, and the pushes each is holding. */
export interface PushQueues<Push> {
  /**
   * Runs one read of the list under `key` and lays the pushes that arrived while it was out over
   * its answer, oldest first, through `apply` (which drops what the answer already outdates).
   * Starting a read empties the queue, whether or not an earlier read ever finished,
   * since whatever came before is in what the hub answers now. Each read owns the queue it opened:
   * a read that was superseded (a refetch with cancelRefetch, a reconnect) never empties or removes
   * the queue of the read that replaced it, and a read that fails leaves none behind.
   */
  readonly read: <Data>(
    client: QueryClient,
    key: string,
    fetch: () => Promise<Data>,
    apply: (state: Data, push: Push) => Data,
  ) => Promise<Data>;
  /** Holds `push` for the read of `key` that is out, if one is. */
  readonly offer: (client: QueryClient, key: string, push: Push) => void;
}

interface OpenRead<Push> {
  readonly pushes: Array<Push>;
}

export const createPushQueues = <Push>(): PushQueues<Push> => {
  const open = new WeakMap<QueryClient, Map<string, OpenRead<Push>>>();
  const readsOf = (client: QueryClient): Map<string, OpenRead<Push>> => {
    const held = open.get(client);
    if (held !== undefined) {
      return held;
    }
    const made = new Map<string, OpenRead<Push>>();
    open.set(client, made);
    return made;
  };
  return {
    read: async (client, key, fetch, apply) => {
      const reads = readsOf(client);
      // the object is the read's token: only the read that opened it may remove it
      const mine: OpenRead<Push> = { pushes: [] };
      reads.set(key, mine);
      try {
        const loaded = await fetch();
        // a superseded read replays the live read's pushes without touching them
        return (reads.get(key)?.pushes ?? []).reduce(apply, loaded);
      } finally {
        if (reads.get(key) === mine) {
          reads.delete(key);
        }
      }
    },
    offer: (client, key, push) => {
      readsOf(client).get(key)?.pushes.push(push);
    },
  };
};
