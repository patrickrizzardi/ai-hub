export const GUEST_ID_KEY = 'hubShareGuestId';
export const GUEST_NAME_KEY = 'hubShareGuestName';
export const GUEST_NAME_MAX = 40;
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/u;
const GUEST_ID_BYTES = 24;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface GuestKeeper {
  readonly id: string;
  name: () => string | null;
  rememberName: (name: string) => void;
  keepsAcrossPages: () => boolean;
}

export const cleanName = (typed: string): string =>
  [...typed.trim().replaceAll(/\s+/gu, ' ')].slice(0, GUEST_NAME_MAX).join('');

export const newGuestId = (fillRandom: (bytes: Uint8Array<ArrayBuffer>) => void): string => {
  const bytes = new Uint8Array(GUEST_ID_BYTES);
  fillRandom(bytes);
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
};

const attempt = <Result>(action: () => Result): Result | null => {
  try {
    return action();
  } catch {
    return null;
  }
};

const succeeded = (action: () => void): boolean => {
  try {
    action();
    return true;
  } catch {
    return false;
  }
};

export const openGuestKeeper = (
  storage: StorageLike | null,
  fillRandom: (bytes: Uint8Array<ArrayBuffer>) => void,
): GuestKeeper => {
  let kept = storage !== null;
  const read = (key: string): string | null =>
    storage === null ? null : attempt(() => storage.getItem(key));
  const write = (key: string, value: string): void => {
    if (storage === null || !succeeded(() => storage.setItem(key, value))) {
      kept = false;
    }
  };
  const storedId = read(GUEST_ID_KEY);
  let id = storedId !== null && GUEST_ID_PATTERN.test(storedId) ? storedId : null;
  if (id === null) {
    id = newGuestId(fillRandom);
    write(GUEST_ID_KEY, id);
  }
  const storedName = read(GUEST_NAME_KEY);
  let name = storedName === null || cleanName(storedName) === '' ? null : cleanName(storedName);
  return {
    id,
    name: () => name,
    rememberName: (typed) => {
      name = cleanName(typed);
      write(GUEST_NAME_KEY, name);
    },
    keepsAcrossPages: () => kept,
  };
};

export const browserStorage = (): StorageLike | null => attempt(() => window.localStorage);
