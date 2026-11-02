import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { gripKeyStep, TextArea } from './TextArea';

afterEach(cleanup);

// Bug: the grip grows the box past its maximum (the page then scrolls) or shrinks it below its start; a grip on the top edge grows it the wrong way. Tier: Medium (every prose editor and the composer grow through it).
test('the grip grows and shrinks the box but never past its limits', async () => {
  const user = userEvent.setup({ delay: null });
  render(<TextArea aria-label="Definition" minHeight={96} maxHeight={96 + gripKeyStep * 2} />);
  const grip = screen.getByRole('separator', { name: 'Resize text box' });
  const height = (): number => Number(grip.getAttribute('aria-valuenow'));

  grip.focus();
  await user.keyboard('{ArrowUp}');
  expect(height()).toBe(96);

  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(height()).toBe(96 + gripKeyStep * 2);
  expect(screen.getByRole('textbox', { name: 'Definition' }).style.height).toBe(
    `${96 + gripKeyStep * 2}px`,
  );

  cleanup();
  render(
    <TextArea aria-label="Message" gripEdge="top" minHeight={48} maxHeight={48 + gripKeyStep} />,
  );
  const topGrip = screen.getByRole('separator', { name: 'Resize text box' });
  topGrip.focus();
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(topGrip.getAttribute('aria-valuenow')).toBe(String(48 + gripKeyStep));
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(topGrip.getAttribute('aria-valuenow')).toBe('48');
});
