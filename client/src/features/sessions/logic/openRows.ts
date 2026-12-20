/**
 * Which rows of one chat the reader has opened, by row key. A row scrolled out of the page is
 * unmounted and a row scrolled back in is built again, so what is open cannot live in the row:
 * the stream holds it here, and the rows that fold read and write it.
 */
export interface OpenRows {
  readonly isOpen: (key: string) => boolean;
  readonly snapshot: () => ReadonlySet<string>;
  readonly setOpen: (key: string, open: boolean) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export const createOpenRows = (): OpenRows => {
  let open: ReadonlySet<string> = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    isOpen: (key) => open.has(key),
    snapshot: () => open,
    setOpen: (key, next) => {
      if (open.has(key) === next) {
        return;
      }
      const changed = new Set(open);
      if (next) {
        changed.add(key);
      } else {
        changed.delete(key);
      }
      open = changed;
      listeners.forEach((notify) => notify());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
