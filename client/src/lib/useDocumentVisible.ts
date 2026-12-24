import { useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void): (() => void) => {
  document.addEventListener('visibilitychange', onChange);
  return (): void => document.removeEventListener('visibilitychange', onChange);
};

const isVisible = (): boolean => document.visibilityState !== 'hidden';

export const useDocumentVisible = (): boolean => useSyncExternalStore(subscribe, isVisible);
