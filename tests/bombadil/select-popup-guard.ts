import { extract } from '@antithesishq/bombadil/browser';

const POPUP_KEY_EVENTS = ['keydown', 'keypress', 'keyup'] as const;
const POPUP_OPENING_KEYS = new Set(['Enter', ' ', 'F4']);
const POPUP_OPENING_ALT_KEYS = new Set(['ArrowDown', 'ArrowUp']);

type GuardedWindow = Window & typeof globalThis & { selectPopupGuardInstalled?: true };

const opensSelectPopup = (event: KeyboardEvent): boolean =>
  POPUP_OPENING_KEYS.has(event.key) || (event.altKey && POPUP_OPENING_ALT_KEYS.has(event.key));

const installSelectPopupGuard = (view: GuardedWindow): void => {
  if (view.selectPopupGuardInstalled === true) {
    return;
  }
  for (const eventType of POPUP_KEY_EVENTS) {
    view.document.addEventListener(
      eventType,
      (event) => {
        if (event.target instanceof view.HTMLSelectElement && opensSelectPopup(event)) {
          event.preventDefault();
        }
      },
      true,
    );
  }
  view.selectPopupGuardInstalled = true;
};

export const selectPopupGuardInstalled = extract((state) => {
  installSelectPopupGuard(state.window as GuardedWindow);
  return true;
});
