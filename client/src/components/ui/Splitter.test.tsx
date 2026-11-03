import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import type { SplitSpec } from '@/lib/splitter';
import { clampSplit, dragSplit, keySplit } from '@/lib/splitter';

import { Splitter } from './Splitter';

afterEach(cleanup);

const below: SplitSpec = {
  orientation: 'horizontal',
  grows: 'forward',
  limits: { min: 150, max: 400 },
  step: 24,
};
const right: SplitSpec = {
  orientation: 'vertical',
  grows: 'backward',
  limits: { min: 320, max: 640 },
  step: 24,
};

// High tier (pure size arithmetic). Catches: a pane dragged or keyed past its limits (the agent
// list swallowing the stream, the sidebar crushing the chat), a key that grows the wrong way, an
// arrow across the bar's axis that moves it, and a column too narrow for both panes giving the
// pane less than its minimum. Past eight cases because three functions share the limits: each
// boundary is checked once, on the function that reaches it first.
test.each([
  ['clamp inside the limits keeps the size, in whole pixels', clampSplit(260.4, below.limits), 260],
  ['clamp below the minimum gives the minimum', clampSplit(20, below.limits), 150],
  ['clamp above the maximum gives the maximum', clampSplit(900, below.limits), 400],
  ['no room to spare: the minimum wins', clampSplit(500, { min: 320, max: 180 }), 320],
  ['ArrowDown grows a pane above the bar', keySplit('ArrowDown', 200, below), 224],
  ['a step past the maximum stops at it', keySplit('ArrowDown', 390, below), 400],
  ['ArrowLeft grows a pane right of the bar', keySplit('ArrowLeft', 480, right), 504],
  ['Home goes to the smallest size', keySplit('Home', 480, right), 320],
  ['End goes to the largest size', keySplit('End', 480, right), 640],
  ['an arrow across the axis is left alone', keySplit('ArrowLeft', 200, below), null],
  ['a drag down grows a pane above the bar', dragSplit(200, 37, below), 237],
  ['a drag left past the limit stops at it', dragSplit(480, -900, right), 640],
])('%s', (_name, actual, expected) => {
  expect(actual).toBe(expected);
});

const Harness = (): ReactElement => {
  const [size, setSize] = useState(480);
  return (
    <Splitter
      aria-label="Resize the Activity list"
      orientation="vertical"
      grows="backward"
      size={size}
      limits={right.limits}
      onSizeChange={setSize}
      onReset={() => setSize(480)}
    />
  );
};

// Medium tier (the keyboard path of the one shared splitter). Catches: a bar that cannot be
// reached or moved from the keyboard, a screen reader told a stale or out-of-range size, and a
// double-click that does not put the default back.
test('the bar moves by keyboard, reports its size, and a double-click resets it', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness />);
  const bar = screen.getByRole('separator', { name: 'Resize the Activity list' });
  expect(bar.getAttribute('aria-orientation')).toBe('vertical');
  expect(bar.getAttribute('aria-valuemin')).toBe('320');
  expect(bar.getAttribute('aria-valuemax')).toBe('640');

  await user.tab();
  expect(document.activeElement).toBe(bar);
  await user.keyboard('{ArrowLeft}{ArrowLeft}');
  expect(bar.getAttribute('aria-valuenow')).toBe('528');
  await user.keyboard('{End}');
  expect(bar.getAttribute('aria-valuenow')).toBe('640');
  await user.keyboard('{ArrowUp}');
  expect(bar.getAttribute('aria-valuenow')).toBe('640');
  await user.keyboard('{Home}');
  expect(bar.getAttribute('aria-valuenow')).toBe('320');
  await user.dblClick(bar);
  expect(bar.getAttribute('aria-valuenow')).toBe('480');
});
