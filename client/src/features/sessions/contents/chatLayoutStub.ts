/*
 * happy-dom has no layout, so a test of the chat's scrolling gives it one: every row is 40px, the
 * spacers are the heights the stream gives them, the scroller shows 800px, and a row's top is the
 * heights above it less the scroll position. This is the layout the stream's own test uses.
 */
export const rowHeight = 40;
export const viewHeight = 800;

const isScroller = (element: Element): boolean => element.classList.contains('overflow-auto');
const holdsRows = (element: Element | null): boolean =>
  [...(element?.children ?? [])].some((child) => child.hasAttribute('data-row-key'));
const isListed = (element: Element): boolean => holdsRows(element.parentElement);
const heightOf = (element: Element): number =>
  element instanceof HTMLElement && element.dataset['rowKey'] !== undefined
    ? rowHeight
    : Number.parseFloat((element as HTMLElement).style.height) || 0;
const scrollerOf = (element: Element): HTMLElement | null => element.closest('.overflow-auto');
const listHeight = (list: Element): number =>
  [...list.children].reduce((total, child) => total + heightOf(child), 0);

const rectOf = (element: Element): DOMRect => {
  let top = 0;
  let height = 0;
  if (isScroller(element)) {
    height = viewHeight;
  } else if (holdsRows(element)) {
    top = -(scrollerOf(element)?.scrollTop ?? 0);
  } else if (isListed(element)) {
    const siblings = [...(element.parentElement?.children ?? [])];
    const above = siblings
      .slice(0, siblings.indexOf(element))
      .reduce((total, sibling) => total + heightOf(sibling), 0);
    top = above - (scrollerOf(element)?.scrollTop ?? 0);
    height = heightOf(element);
  } else if (element.closest('[data-row-key]') !== null && !element.hasAttribute('data-row-key')) {
    // a heading inside a row: at the row's top. A row that has left the page (the resize observer
    // reports it a microtask later) is its own closest row, and has no place: recursing on it
    // would never end.
    return rectOf(element.closest('[data-row-key]') as Element);
  }
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
  } as DOMRect;
};

class SizedResizeObserver {
  constructor(private readonly report: (entries: Array<{ target: Element }>) => void) {}
  observe(target: Element): void {
    queueMicrotask(() => this.report([{ target }]));
  }
  unobserve(): void {
    // sizes are reported when a target is observed
  }
  disconnect(): void {
    // sizes are reported when a target is observed
  }
}

/** Puts the layout in place; returns what takes it out again. */
export const stubChatLayout = (): (() => void) => {
  const globals = globalThis as unknown as { ResizeObserver: unknown };
  const undo: Array<() => void> = [];
  const stub = (target: object, name: string, descriptor: PropertyDescriptor): void => {
    const before = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
    undo.push(() => {
      if (before === undefined) {
        Reflect.deleteProperty(target, name);
      } else {
        Object.defineProperty(target, name, before);
      }
    });
  };
  const resizeObserver = globals.ResizeObserver;
  globals.ResizeObserver = SizedResizeObserver;
  undo.push(() => {
    globals.ResizeObserver = resizeObserver;
  });
  stub(HTMLElement.prototype, 'clientHeight', {
    get(this: HTMLElement) {
      return isScroller(this) ? viewHeight : 0;
    },
  });
  stub(HTMLElement.prototype, 'scrollHeight', {
    get(this: HTMLElement) {
      const list = this.querySelector('[data-row-key]')?.parentElement;
      return isScroller(this) && list !== null && list !== undefined ? listHeight(list) : 0;
    },
  });
  stub(HTMLElement.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      return rectOf(this);
    },
  });
  // centres the element in its scroller, as a browser does
  stub(HTMLElement.prototype, 'scrollIntoView', {
    value(this: HTMLElement) {
      const scroller = scrollerOf(this);
      if (scroller !== null) {
        const { top, height } = rectOf(this);
        scroller.scrollTop += top - (viewHeight - height) / 2;
      }
    },
  });
  return (): void =>
    undo
      .splice(0)
      .reverse()
      .forEach((restore) => restore());
};
