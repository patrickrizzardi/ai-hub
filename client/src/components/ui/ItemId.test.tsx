import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { ItemId } from './ItemId';
import { TooltipProvider } from './Tooltip';

afterEach(cleanup);

const sessionId = '3f9c21ab-77d0-4c1e-9a52-0be4f3a8d611';

// Bug: the header button copies the 8-character form it shows, or "#2", and the hub tools reject it. Tier: Low (named by the ask: copy puts the full id on the clipboard).
test('the header id copies the bare id, a UUID whole', async () => {
  const user = userEvent.setup({ delay: null });
  const written: Array<string> = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string): Promise<void> => (written.push(text), Promise.resolve()),
    },
  });
  render(
    <TooltipProvider>
      <ItemId id={2} kind="rule" />
      <ItemId id={sessionId} kind="session" />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Copy rule #2' }));
  await user.click(screen.getByRole('button', { name: `Copy session ${sessionId}` }));
  expect(written).toEqual(['2', sessionId]);
  expect(screen.getByRole('button', { name: `Copied ${sessionId}` })).toBeDefined();
});
