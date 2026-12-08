import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { RailTab } from './RailTab';

const calls = { toggles: 0, moves: [] as Array<number> };
const originals = {
  offsetParent: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent'),
  rect: HTMLElement.prototype.getBoundingClientRect,
};

// the tab sits in a 1000px-tall container with no strips: the range is 48..944 (40 + 8, 1000 - 56)
beforeEach(() => {
  calls.toggles = 0;
  calls.moves = [];
  const container = document.createElement('div');
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get: () => container,
  });
  HTMLElement.prototype.getBoundingClientRect = (): DOMRect =>
    ({ top: 0, bottom: 1000, height: 1000 }) as DOMRect;
});
afterEach(() => {
  cleanup();
  if (originals.offsetParent !== undefined) {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', originals.offsetParent);
  }
  HTMLElement.prototype.getBoundingClientRect = originals.rect;
});

const draw = (open: boolean, needYou = 0): HTMLElement => {
  render(
    <RailTab
      open={open}
      fraction={0.5}
      needYou={needYou}
      onToggle={() => {
        calls.toggles += 1;
      }}
      onMove={(fraction) => calls.moves.push(fraction)}
    />,
  );
  return screen.getByRole('button');
};

// Bug: pressing the tab does nothing, or the state is not announced. Tier: Medium (user flow).
test('a click toggles, and the tab says whether the rail is open', () => {
  const tab = draw(false, 1);
  expect(tab.getAttribute('aria-expanded')).toBe('false');
  expect(tab.getAttribute('aria-controls')).toBe('project-rail');
  expect(tab.getAttribute('aria-label')).toBe('Show projects · 1 project needs you');
  expect(screen.getByText('!1')).toBeTruthy();
  fireEvent.click(tab);
  expect(calls.toggles).toBe(1);
});

test('open, the tab says Hide projects and carries no badge', () => {
  draw(true, 2);
  expect(screen.getByRole('button', { name: 'Hide projects' }).getAttribute('aria-expanded')).toBe(
    'true',
  );
  expect(screen.queryByText('!2')).toBeNull();
});

// Bug: letting go of a drag also opens the rail, or a 4px wobble moves it instead of clicking.
test('a press that moves under 4px is a click; 4px or more is a drag that moves and never toggles', () => {
  const tab = draw(false);
  fireEvent.pointerDown(tab, { button: 0, clientY: 500, pointerId: 1 });
  fireEvent.pointerMove(tab, { clientY: 503, pointerId: 1 });
  fireEvent.pointerUp(tab, { clientY: 503, pointerId: 1 });
  fireEvent.click(tab);
  expect(calls).toEqual({ toggles: 1, moves: [] });

  fireEvent.pointerDown(tab, { button: 0, clientY: 500, pointerId: 1 });
  fireEvent.pointerMove(tab, { clientY: 200, pointerId: 1 });
  fireEvent.pointerUp(tab, { clientY: 200, pointerId: 1 });
  fireEvent.click(tab);
  expect(calls.toggles).toBe(1);
  // the tab began at 496 (the middle of 48..944); 300px up lands on 196: (196 - 48) / 896
  expect(calls.moves).toHaveLength(1);
  expect(calls.moves[0]).toBeCloseTo(148 / 896, 5);
});

test('Esc during a drag puts the tab back: nothing is saved and nothing toggles', () => {
  const tab = draw(false);
  fireEvent.pointerDown(tab, { button: 0, clientY: 500, pointerId: 1 });
  fireEvent.pointerMove(tab, { clientY: 300, pointerId: 1 });
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.pointerUp(tab, { clientY: 300, pointerId: 1 });
  fireEvent.click(tab);
  expect(calls).toEqual({ toggles: 0, moves: [] });
});

test('a drag cannot pass the limits', () => {
  const tab = draw(false);
  fireEvent.pointerDown(tab, { button: 0, clientY: 500, pointerId: 1 });
  fireEvent.pointerMove(tab, { clientY: -900, pointerId: 1 });
  fireEvent.pointerUp(tab, { clientY: -900, pointerId: 1 });
  expect(calls.moves).toEqual([0]);
});

// Bug: keyboard users cannot move the tab out of the way.
test('focused, arrow keys, Shift+arrow, Home and End move the tab', () => {
  const tab = draw(false);
  fireEvent.keyDown(tab, { key: 'ArrowUp' });
  fireEvent.keyDown(tab, { key: 'ArrowDown', shiftKey: true });
  fireEvent.keyDown(tab, { key: 'Home' });
  fireEvent.keyDown(tab, { key: 'End' });
  fireEvent.keyDown(tab, { key: 'a' });
  expect(calls.moves).toEqual([(480 - 48) / 896, (560 - 48) / 896, 0, 1]);
});
