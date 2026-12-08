import { afterEach, expect, test } from 'bun:test';

import {
  clampTop,
  defaultRailPrefs,
  fractionFromTop,
  readRailPrefs,
  tabLabel,
  tabRange,
  topAfterKey,
  topFromFraction,
  writeRailPrefs,
} from './railPlacement';

afterEach(() => window.localStorage.clear());

// the range of a 1040px desk whose strips end at 128: 8px below them to 8px above the foot
const range = tabRange(128, 1040);

// Bug: the tab covers the strips or hangs off the window's foot. Tier: High (pure limits).
test('the tab moves from 8px below the strips to 8px above the foot, itself 48px tall', () => {
  expect(range).toEqual({ min: 136, max: 984 });
  expect(clampTop(0, range)).toBe(136);
  expect(clampTop(5000, range)).toBe(984);
  expect(clampTop(500, range)).toBe(500);
});

// Bug: a window shorter than the strips plus the tab sends the max above the min.
test('a container too short for the tab pins it to the top limit', () => {
  expect(tabRange(128, 100)).toEqual({ min: 136, max: 136 });
  expect(fractionFromTop(300, tabRange(128, 100))).toBe(0.5);
});

// Bug: the remembered height drifts or jumps when the window is resized.
test('a fraction survives a resize: the same share of whatever range there is', () => {
  const middle = topFromFraction(0.5, range);
  expect(middle).toBe(560);
  expect(fractionFromTop(middle, range)).toBe(0.5);
  const taller = tabRange(128, 2080);
  expect(topFromFraction(fractionFromTop(middle, range), taller)).toBe(1080);
  expect(topFromFraction(-1, range)).toBe(136);
  expect(topFromFraction(9, range)).toBe(984);
});

// Bug: a key moves the tab by the wrong step, or past a limit.
test('arrow keys move 16px, Shift 64px, Home and End go to the limits, nothing leaves the range', () => {
  expect(topAfterKey('ArrowUp', false, 500, range)).toBe(484);
  expect(topAfterKey('ArrowDown', false, 500, range)).toBe(516);
  expect(topAfterKey('ArrowUp', true, 500, range)).toBe(436);
  expect(topAfterKey('ArrowDown', true, 500, range)).toBe(564);
  expect(topAfterKey('ArrowUp', false, 140, range)).toBe(136);
  expect(topAfterKey('ArrowDown', true, 980, range)).toBe(984);
  expect(topAfterKey('Home', false, 500, range)).toBe(136);
  expect(topAfterKey('End', false, 500, range)).toBe(984);
  expect(topAfterKey('Enter', false, 500, range)).toBeNull();
});

test('the label says what the tab does and how many projects need you', () => {
  expect(tabLabel(true, 3)).toBe('Hide projects');
  expect(tabLabel(false, 0)).toBe('Show projects');
  expect(tabLabel(false, 1)).toBe('Show projects · 1 project needs you');
  expect(tabLabel(false, 2)).toBe('Show projects · 2 projects need you');
});

// Bug: damaged storage breaks the Editor's first paint instead of falling back to closed.
test('the prefs are remembered, and anything unreadable gives closed in the middle', () => {
  expect(readRailPrefs()).toEqual(defaultRailPrefs);
  writeRailPrefs({ open: true, fraction: 0.25 });
  expect(readRailPrefs()).toEqual({ open: true, fraction: 0.25 });
  window.localStorage.setItem('editorRail', '{nope');
  expect(readRailPrefs()).toEqual(defaultRailPrefs);
  window.localStorage.setItem('editorRail', JSON.stringify({ open: 'yes', fraction: 7 }));
  expect(readRailPrefs()).toEqual(defaultRailPrefs);
  window.localStorage.setItem('editorRail', 'null');
  expect(readRailPrefs()).toEqual(defaultRailPrefs);
});
