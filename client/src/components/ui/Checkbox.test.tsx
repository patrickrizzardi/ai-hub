import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import type { CheckState } from './Checkbox';
import { Checkbox } from './Checkbox';

afterEach(cleanup);

const Harness = (): ReactElement => {
  const [checked, setChecked] = useState<CheckState>('indeterminate');
  return <Checkbox aria-label="Attach all" checked={checked} onCheckedChange={setChecked} />;
};

// Bug: a half-ticked group box that detaches everything when clicked, or reads as ticked to a screen reader. Tier: Medium (bulk edit relies on it).
test('a half-ticked box is announced as mixed and a click ticks it', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness />);
  const box = screen.getByRole('checkbox', { name: 'Attach all' });
  expect(box.getAttribute('aria-checked')).toBe('mixed');
  await user.click(box);
  expect(box.getAttribute('aria-checked')).toBe('true');
  await user.click(box);
  expect(box.getAttribute('aria-checked')).toBe('false');
});
