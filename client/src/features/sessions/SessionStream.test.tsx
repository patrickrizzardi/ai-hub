import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

import type { TranscriptEntry } from './api/types';
import { SessionStream } from './components/SessionStream';
import { createLiveStore } from './logic/liveStore';
import type { LiveStore } from './logic/liveStore';
import { dispatchTool } from './logic/tools';
import { maxMountedRows } from './logic/window';
import {
  fakeSessionsServer,
  HubHarness,
  rootId,
  sessionEntry,
  stored,
  toolResultEntry,
  toolUseEntry,
} from './testServer';

/*
 * happy-dom has no layout, so the window gets one here: every row is 40px, the spacers are the
 * heights the stream gives them, the scroller shows 800px, and a row's top is the heights above it
 * less the scroll position. The ResizeObserver reports a row's height when it is observed. That is
 * enough to prove which rows the stream keeps, that it follows the end and leaves a reader who has
 * scrolled up alone, and that unmounted rows hold nothing; it cannot prove that the view does not
 * jump when measured rows replace estimated ones, which is checked in a real browser.
 */
const rowHeight = 40;
const viewHeight = 800;

const isScroller = (element: Element): boolean =>
  element.getAttribute('role') === 'region' &&
  element.getAttribute('aria-label') === 'Conversation transcript';
const holdsRows = (element: Element | null): boolean =>
  [...(element?.children ?? [])].some((child) => child.hasAttribute('data-row-key'));
const isListed = (element: Element): boolean => holdsRows(element.parentElement);
const heightOf = (element: Element): number =>
  element instanceof HTMLElement && element.dataset['rowKey'] !== undefined
    ? rowHeight
    : Number.parseFloat((element as HTMLElement).style.height) || 0;
const scrollerOf = (element: Element): HTMLElement | null => {
  for (let ancestor = element.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
    if (isScroller(ancestor)) {
      return ancestor;
    }
  }
  return null;
};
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
    const scrolled = scrollerOf(element)?.scrollTop ?? 0;
    const above = [...(element.parentElement?.children ?? [])]
      .slice(0, [...(element.parentElement?.children ?? [])].indexOf(element))
      .reduce((total, sibling) => total + heightOf(sibling), 0);
    top = above - scrolled;
    height = heightOf(element);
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

const globals = globalThis as unknown as { ResizeObserver: unknown };
const originals: Array<() => void> = [];
const stub = (target: object, name: string, descriptor: PropertyDescriptor): void => {
  const before = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, ...descriptor });
  originals.push(() => {
    if (before === undefined) {
      Reflect.deleteProperty(target, name);
    } else {
      Object.defineProperty(target, name, before);
    }
  });
};

beforeAll(() => {
  const before = globals.ResizeObserver;
  globals.ResizeObserver = SizedResizeObserver;
  originals.push(() => {
    globals.ResizeObserver = before;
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
});

afterAll(() => {
  originals
    .splice(0)
    .reverse()
    .forEach((restore) => restore());
});

afterEach(cleanup);

const turns = 2;
const steps = 90;
const lastFile = `file-${turns * steps - 1}`;
/** Four dispatches sit in the middle of the chat (the end of the first turn, the start of the second). */
const dispatchesIn = (turn: number, step: number): boolean =>
  (turn === 0 && step >= steps - 2) || (turn === 1 && step < 2);
const childOf = (n: number): string => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;

/**
 * 2 turns of a question, then 90 steps each: a line of narration, except the first and last steps
 * (a tool call each) and the dispatches in the middle. 182 rows.
 */
const longTranscript = (): Array<TranscriptEntry> => {
  const entries: Array<TranscriptEntry> = [];
  let index = 0;
  for (let turn = 0; turn < turns; turn += 1) {
    entries.push(stored(index++, 'user', `Question ${turn}`));
    for (let step = 0; step < steps; step += 1) {
      const n = turn * steps + step;
      const dispatch = dispatchesIn(turn, step);
      if (!dispatch && n !== 0 && n !== turns * steps - 1) {
        entries.push(stored(index++, 'assistant', `Narration ${n}`));
        continue;
      }
      entries.push(
        toolUseEntry(
          index++,
          `call-${n}`,
          dispatch ? `dispatch_agent agent ${n}` : `Read file-${n}`,
          dispatch ? dispatchTool : 'Read',
        ),
      );
      entries.push(
        toolResultEntry(index++, `call-${n}`, 'ok', dispatch ? { childSessionId: childOf(n) } : {}),
      );
    }
  }
  return entries;
};

/** A live store that counts how many listeners are subscribed to it right now. */
const countedStore = (): { store: LiveStore; subscribers: () => number } => {
  const store = createLiveStore();
  let subscribers = 0;
  return {
    subscribers: () => subscribers,
    store: {
      ...store,
      subscribe: (listener) => {
        subscribers += 1;
        const release = store.subscribe(listener);
        return () => {
          subscribers -= 1;
          release();
        };
      },
    },
  };
};

/** The rows of the chat in the page: narration lines, tool rows and dispatch cards. */
const mounted = (): number => screen.queryAllByText(/^(Narration \d+|file-\d+|Dispatched)$/).length;

const scrollTo = async (scroller: HTMLElement, top: number | 'end'): Promise<void> => {
  await act(async () => {
    scroller.scrollTop = top === 'end' ? scroller.scrollHeight : top;
    fireEvent.scroll(scroller);
    await Promise.resolve();
  });
};

interface OpenChat {
  readonly scroller: HTMLElement;
  readonly subscribers: () => number;
  /** The keys of the rows that rendered since the last call, oldest first. */
  readonly rendered: () => Array<string>;
  /** A live word of the agent's answer reaches the stream. */
  readonly stream: (text: string) => void;
}

/** The long chat on screen, opened at its end. */
const openLongChat = async (): Promise<OpenChat> => {
  const counted = countedStore();
  const children = Array.from({ length: turns * steps }, (_, n) => n)
    .filter((n) => dispatchesIn(Math.floor(n / steps), n % steps))
    .map((n) =>
      sessionEntry(childOf(n), { agentId: 2, title: `Child ${n}`, parentSessionId: rootId }),
    );
  const server = fakeSessionsServer({ [rootId]: longTranscript() }, { pageLimit: 1_000 });
  const renders: Array<string> = [];
  render(
    <HubHarness transport={server.transport} entry="/">
      <SessionStream
        session={sessionEntry(rootId)}
        tree={[sessionEntry(rootId), ...children]}
        store={counted.store}
        agentName={() => 'planner'}
        selectedAgentId=""
        onSelectAgent={() => undefined}
        onForceSend={() => undefined}
        onRowRender={(key) => renders.push(key)}
      />
    </HubHarness>,
  );
  await screen.findByText(lastFile);
  const scroller = screen.getByRole('region', { name: 'Conversation transcript' });
  return {
    scroller,
    subscribers: counted.subscribers,
    rendered: () => renders.splice(0),
    stream: (text) => {
      act(() => {
        counted.store.dispatch({
          type: 'event',
          event: { type: 'answer', sessionId: rootId, block: 1, text },
          at: Date.now(),
        });
      });
    },
  };
};

/** The count holds at the end, the middle (cards in the page, subscribed) and the top (the oldest rows). */
const scrollAround = async ({ scroller, subscribers }: OpenChat): Promise<number> => {
  // the newest rows of the 182, not all of them
  expect(mounted()).toBeGreaterThan(15);
  expect(mounted()).toBeLessThanOrEqual(maxMountedRows);
  expect(screen.queryByText('Question 0')).toBeNull();
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  const atEnd = subscribers();
  // a row opened here must still be open when it comes back
  fireEvent.click(screen.getByText(lastFile));

  await scrollTo(scroller, Math.round((scroller.scrollHeight - viewHeight) / 2));
  await screen.findAllByText('Dispatched');
  expect(mounted()).toBeLessThanOrEqual(maxMountedRows);
  expect(subscribers()).toBeGreaterThan(atEnd);

  await scrollTo(scroller, 0);
  await screen.findByText('Question 0');
  expect(screen.getByText('file-0')).toBeDefined();
  expect(screen.queryByText(lastFile)).toBeNull();
  expect(mounted()).toBeLessThanOrEqual(maxMountedRows);
  return atEnd;
};

// Bug: every entry of a long chat is in the DOM, so the page slows with the length of the chat (measured
// at 12,800 nodes for a 1,700-entry session); or the window drops the end, loses what you opened, or keeps
// the cards of rows it unloaded subscribed.
// Tier: Medium (the chat's windowing and follow contract).
test('a long chat keeps a bounded number of rows wherever you scroll, and what you opened stays open', async () => {
  const chat = await openLongChat();
  const atEnd = await scrollAround(chat);
  await scrollTo(chat.scroller, 'end');
  const last = (await screen.findByText(lastFile)).closest('button');
  expect(last?.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryAllByText('Dispatched')).toHaveLength(0);
  expect(chat.subscribers()).toBe(atEnd);
});

// Bug: every streamed word re-renders every row of the chat (35 ms a word on a 1,700-entry session), or a
// word scrolls a reader who is up in the chat back to the end, or the end stops following new words.
// Tier: Medium (the chat's live-update contract).
test('a streamed word renders only the row that holds it, follows the end, and leaves a reader who scrolled up alone', async () => {
  const { scroller, stream, rendered } = await openLongChat();
  const shown = mounted();
  expect(shown).toBeGreaterThan(15);

  await scrollTo(scroller, 0);
  stream('Streaming');
  expect(scroller.scrollTop).toBe(0);
  expect(screen.getByText('Question 0')).toBeDefined();

  await scrollTo(scroller, 'end');
  await screen.findByText(/Streaming/);
  await act(async () => {
    await Promise.resolve();
  });
  rendered();
  stream(' on');
  await screen.findByText(/Streaming on/);
  expect(rendered()).toEqual(['live-0']);
  expect(mounted()).toBeLessThanOrEqual(maxMountedRows);
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
});

const chiefChat = (): Array<TranscriptEntry> => [
  stored(0, 'user', 'Pause all your engineers'),
  ...Array.from({ length: 60 }, (_, n) => stored(n + 1, 'assistant', `Chief narration ${n}`)),
];

const openChiefChat = async (): Promise<{ scroller: HTMLElement; store: LiveStore }> => {
  const store = createLiveStore();
  const server = fakeSessionsServer({ [rootId]: chiefChat() }, { pageLimit: 1_000 });
  render(
    <HubHarness transport={server.transport} entry="/">
      <SessionStream
        session={sessionEntry(rootId, { state: 'idle', active: false })}
        tree={[sessionEntry(rootId)]}
        store={store}
        agentName={() => 'planner'}
        selectedAgentId=""
        onSelectAgent={() => undefined}
        onForceSend={() => undefined}
      />
    </HubHarness>,
  );
  await screen.findByText('Chief narration 59');
  return { scroller: screen.getByRole('region', { name: 'Conversation transcript' }), store };
};

const hubTurnArrives = (store: LiveStore, id: string, card: string, reply: string): void => {
  act(() => {
    store.dispatch({
      type: 'event',
      event: {
        type: 'turnEnd',
        sessionId: rootId,
        resultUuid: 'r',
        isError: false,
        cancelled: false,
        terminalReason: null,
        undelivered: [],
        durationMs: 1,
        inputTokens: 1,
        outputTokens: 1,
      },
      at: Date.now(),
    });
    store.dispatch({
      type: 'event',
      event: {
        type: 'messageDelivered',
        sessionId: rootId,
        id,
        text: `A task board card you watch changed: ${card}`,
        from: { kind: 'hub' },
      },
      at: Date.now(),
    });
    store.dispatch({
      type: 'event',
      event: { type: 'answer', sessionId: rootId, block: 1, text: reply },
      at: Date.now(),
    });
  });
};

const noArrow = (): void => {
  expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
};

const scrollUp = async (scroller: HTMLElement, rows: number): Promise<number> => {
  await scrollTo(scroller, scroller.scrollHeight - viewHeight - rows * rowHeight);
  return scroller.scrollTop;
};

const sendMessage = (store: LiveStore, text: string): void => {
  act(() => {
    store.dispatch({
      type: 'sent',
      sessionId: rootId,
      text,
      busy: false,
      at: Date.now(),
      order: 0,
      clientId: 'send-0',
    });
  });
};

test('Medium: the view follows a hub-started turn until Chief scrolls up, and following resumes when he reaches the bottom by hand or with the arrow (bugs: hub turns were never followed and following never came back; a scroll-up whose event had not fired yet was undone by the next render)', async () => {
  const { scroller, store } = await openChiefChat();
  stub(window, 'matchMedia', {
    value: (): object => ({ matches: true }),
  });

  hubTurnArrives(store, 'h1', '#3340', 'The tracking has started.');
  await screen.findByText('The tracking has started.');
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  noArrow();

  const heldAt = await scrollUp(scroller, 10);
  await screen.findByRole('button', { name: 'Jump to latest' });
  hubTurnArrives(store, 'h2', '#3341', 'Moved to needs review.');
  const arrow = await screen.findByRole('button', { name: 'Jump to latest, 1 new' });
  expect(scroller.scrollTop).toBe(heldAt);

  await scrollTo(scroller, 'end');
  noArrow();
  hubTurnArrives(store, 'h3', '#3342', 'Reviewed.');
  await screen.findByText('Reviewed.');
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  noArrow();

  await scrollUp(scroller, 10);
  hubTurnArrives(store, 'h4', '#3343', 'Merged.');
  fireEvent.click(await screen.findByRole('button', { name: /Jump to latest, 1 new/ }));
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  expect(arrow.isConnected).toBe(true);
  await act(async (): Promise<void> => {
    fireEvent.scroll(scroller);
    await Promise.resolve();
  });
  noArrow();
  hubTurnArrives(store, 'h5', '#3344', 'Done.');
  await screen.findByText('Done.');
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  noArrow();

  const readerTop = scroller.scrollHeight - viewHeight - 10 * rowHeight;
  scroller.scrollTop = readerTop;
  hubTurnArrives(store, 'h6', '#3345', 'Archived.');
  await screen.findByRole('button', { name: /Jump to latest/ });
  expect(scroller.scrollTop).toBe(readerTop);
  await scrollTo(scroller, 'end');

  const turn = await screen.findByRole('button', {
    name: /Hub.*A task board card you watch changed: #3340/,
  });
  expect(turn.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getAllByText('The tracking has started.')).toHaveLength(1);
  fireEvent.click(turn);
  expect(turn.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getAllByText('The tracking has started.')).toHaveLength(1);
});

test('Medium: sending a message while scrolled up leaves the view where Chief was reading, and while following it stays at the end (bug: a send jumped him away from what he was reading)', async () => {
  const { scroller, store } = await openChiefChat();

  sendMessage(store, 'first while following');
  await screen.findByText('first while following');
  expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  noArrow();

  const heldAt = await scrollUp(scroller, 10);
  sendMessage(store, 'second while reading');
  await screen.findByRole('button', { name: /Jump to latest/ });
  expect(scroller.scrollTop).toBe(heldAt);
});

const clampScrollLikeABrowser = (scroller: HTMLElement): (() => void) => {
  const before = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (before?.get === undefined || before.set === undefined) {
    throw new Error('Element.prototype has no scrollTop accessor to clamp');
  }
  const { get, set } = before;
  const lastTop = (): number => Math.max(0, scroller.scrollHeight - viewHeight);
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element): number {
      const held = get.call(this) as number;
      return this === scroller ? Math.min(held, lastTop()) : held;
    },
    set(this: Element, value: number) {
      set.call(this, this === scroller ? Math.min(value, lastTop()) : value);
    },
  });
  return (): void => {
    Object.defineProperty(Element.prototype, 'scrollTop', before);
  };
};

const streamAnswerBlocks = (store: LiveStore, count: number): void => {
  act(() => {
    for (let block = 0; block < count; block += 1) {
      store.dispatch({
        type: 'event',
        event: { type: 'answer', sessionId: rootId, block, text: `Live narration ${block}` },
        at: Date.now(),
      });
    }
  });
};

test('Medium: the view stays where it was when a reconnect empties and refills the live rows (bug: the browser pushed the reader up the chat for good)', async () => {
  const { scroller, store } = await openChiefChat();
  const restoreScrollTop = clampScrollLikeABrowser(scroller);
  try {
    streamAnswerBlocks(store, 10);
    await screen.findByText('Live narration 9');
    await scrollUp(scroller, 5);
    hubTurnArrives(store, 'h1', '#3340', 'The tracking has started.');
    await screen.findByRole('button', { name: /Jump to latest/ });
    const heldAt = scroller.scrollTop;

    act(() => {
      store.dispatch({ type: 'reset' });
    });
    await act(async (): Promise<void> => {
      fireEvent.scroll(scroller);
      await Promise.resolve();
    });
    expect(screen.queryByText('Live narration 9')).toBeNull();

    streamAnswerBlocks(store, 10);
    hubTurnArrives(store, 'h1', '#3340', 'The tracking has started.');
    await screen.findByText('Live narration 9');
    await act(async (): Promise<void> => {
      await Promise.resolve();
    });
    expect(scroller.scrollTop).toBe(heldAt);
  } finally {
    restoreScrollTop();
  }
});

test('Medium: a reconnect that empties and refills the live rows keeps a following view following', async () => {
  const { scroller, store } = await openChiefChat();
  const restoreScrollTop = clampScrollLikeABrowser(scroller);
  try {
    streamAnswerBlocks(store, 10);
    await screen.findByText('Live narration 9');
    act(() => {
      store.dispatch({ type: 'reset' });
    });
    await act(async (): Promise<void> => {
      fireEvent.scroll(scroller);
      await Promise.resolve();
    });
    expect(screen.queryByText('Live narration 9')).toBeNull();

    streamAnswerBlocks(store, 10);
    await screen.findByText('Live narration 9');
    await act(async (): Promise<void> => {
      await Promise.resolve();
    });
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - viewHeight);
    noArrow();
  } finally {
    restoreScrollTop();
  }
});
