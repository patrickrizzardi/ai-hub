import { Window } from 'happy-dom';

// A DOM for the client's tests. Only the DOM-facing globals are copied onto globalThis: fetch,
// URL, Request and the rest keep Bun's own versions, because the server's tests run in the same
// `bun test` process and rely on them.
const domWindow = new Window({ url: 'http://localhost/' });
const domGlobals = [
  'document',
  'navigator',
  'location',
  'history',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  // Radix's Select looks for the form its hidden input belongs to
  'HTMLFormElement',
  'SVGElement',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
  'PointerEvent',
  'FocusEvent',
  'InputEvent',
  'MutationObserver',
  // inert here (it never reports a size); a test that needs sizes installs its own
  'ResizeObserver',
  // Radix's focus trap (every Dialog) walks the tree with a NodeFilter
  'NodeFilter',
  'DocumentFragment',
  'ShadowRoot',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

const target = globalThis as unknown as Record<string, unknown>;
const source = domWindow as unknown as Record<string, unknown>;
target['window'] = domWindow;
for (const name of domGlobals) {
  target[name] = source[name];
}
target['IS_REACT_ACT_ENVIRONMENT'] = true;

const ASYNC_WAIT_LIVENESS_MS = 15_000;
const { configure } = await import('@testing-library/dom');
configure({ asyncUtilTimeout: ASYNC_WAIT_LIVENESS_MS });
