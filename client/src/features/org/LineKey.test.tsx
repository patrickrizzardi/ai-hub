import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { afterEach, expect, test } from 'bun:test';

import { TooltipProvider } from '@/components/ui/Tooltip';

import { LineLegend } from './LineKey';

afterEach(cleanup);

test.each([
  ['Delegate', /drag from a seat's bottom handle/i],
  ['Consult', /drag from a seat's side handle/i],
  ['Observe', /hold Alt \(Option on a Mac\) and drag from a seat's side handle/i],
])(
  '[Low] %s legend tooltip says how to draw the line, which Chief had to guess',
  async (kind, howToDraw) => {
    render(
      <TooltipProvider>
        <LineLegend hint="" />
      </TooltipProvider>,
    );
    act(() => {
      fireEvent.focus(screen.getByText(new RegExp(`^${kind} ·`)));
    });
    expect((await screen.findByRole('tooltip')).textContent).toMatch(howToDraw);
  },
);
