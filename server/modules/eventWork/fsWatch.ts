import { watch } from 'node:fs';

export interface WatchHandlers {
  onChange: () => void;
  onTrouble: (why: string) => void;
}

export type ArmWatch = (handlers: WatchHandlers) => (() => void) | Promise<() => void>;

const FIRST_REARM_MS = 2_000;
const MAX_REARM_MS = 60_000;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const watchFolder =
  (
    path: string,
    {
      recursive = false,
      onlyNamed = () => true,
    }: { recursive?: boolean; onlyNamed?: (name: string) => boolean } = {},
  ): ArmWatch =>
  ({ onChange, onTrouble }) => {
    try {
      const watcher = watch(path, { recursive, persistent: false }, (_kind, name) => {
        if (typeof name === 'string' && !onlyNamed(name)) return;
        onChange();
      });
      watcher.on('error', (error) => {
        onTrouble(`the watch of ${path} failed: ${error.message}`);
      });
      return () => {
        watcher.close();
      };
    } catch (error) {
      onTrouble(`the watch of ${path} could not be armed: ${reasonOf(error)}`);
      return () => undefined;
    }
  };

export const keepWatching = (label: string, arm: ArmWatch, onChange: () => void): (() => void) => {
  const state = {
    stopped: false,
    troubled: false,
    stopCurrent: null as (() => void) | null,
    rearmTimer: null as ReturnType<typeof setTimeout> | null,
    rearmInMs: FIRST_REARM_MS,
  };
  const logged = new Set<string>();
  const hasStopped = (): boolean => state.stopped;
  const hasTroubled = (): boolean => state.troubled;

  const start = async (): Promise<void> => {
    if (state.stopped) return;
    state.troubled = false;
    const onTrouble = (why: string): void => {
      if (state.troubled || state.stopped) return;
      state.troubled = true;
      if (!logged.has(why)) {
        logged.add(why);
        console.error(`${label} lost a filesystem watch: ${why}`);
      }
      state.stopCurrent?.();
      state.stopCurrent = null;
      onChange();
      state.rearmTimer = setTimeout(() => {
        state.rearmTimer = null;
        start().catch(() => undefined);
      }, state.rearmInMs);
      state.rearmTimer.unref();
      state.rearmInMs = Math.min(state.rearmInMs * 2, MAX_REARM_MS);
    };
    try {
      const stop = await arm({ onChange, onTrouble });
      if (hasStopped() || hasTroubled()) {
        stop();
        return;
      }
      state.stopCurrent = stop;
    } catch (error) {
      onTrouble(reasonOf(error));
    }
  };

  start().catch(() => undefined);
  return () => {
    state.stopped = true;
    state.stopCurrent?.();
    state.stopCurrent = null;
    if (state.rearmTimer !== null) clearTimeout(state.rearmTimer);
  };
};
