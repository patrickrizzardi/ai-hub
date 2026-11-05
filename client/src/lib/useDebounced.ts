import { createContext, useContext, useEffect, useState } from 'react';

/**
 * How long a value must hold still before `useDebounced` passes it on, in milliseconds, for every
 * caller below the provider. A test provides 0, so it waits on the answer instead of a real timer.
 */
export const DebounceDelay = createContext<number | null>(null);

/**
 * `value` once it has stopped changing for `ms` (or the delay a `DebounceDelay` provider sets), so
 * a request made from what the user types is sent when they pause, not on every key.
 */
export const useDebounced = <Value>(value: Value, ms: number): Value => {
  const override = useContext(DebounceDelay);
  const delay = override ?? ms;
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, delay);
    return (): void => {
      clearTimeout(timer);
    };
  }, [value, delay]);
  return settled;
};
