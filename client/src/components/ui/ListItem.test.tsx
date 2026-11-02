import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { ListBox, ListItem } from './ListItem';

afterEach(cleanup);

const names = ['executor', 'recon', 'planner'];

const Harness = (): ReactElement => {
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  return (
    <ListBox aria-label="Agents" multiselectable>
      {names.map((name) => (
        <ListItem
          key={name}
          title={name}
          checked={picked.includes(name)}
          onSelect={() =>
            setPicked(picked.includes(name) ? picked.filter((x) => x !== name) : [...picked, name])
          }
        />
      ))}
    </ListBox>
  );
};

// Bug: a keyboard user cannot move through a sidebar list or pick rows in a multi-select one, or a picked row reads as unpicked to a screen reader. Tier: Medium (every sidebar list goes through it).
test('arrow keys move the highlight and Space picks rows in a multi-select list', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness />);
  const list = screen.getByRole('listbox', { name: 'Agents' });
  list.focus();
  await user.keyboard('{ArrowDown} ');
  await user.keyboard('{End} ');
  const selected = (name: string): string | null =>
    screen.getByRole('option', { name }).getAttribute('aria-selected');
  expect(selected('executor')).toBe('false');
  expect(selected('recon')).toBe('true');
  expect(selected('planner')).toBe('true');
  expect(list.getAttribute('aria-activedescendant')).toBe(
    screen.getByRole('option', { name: 'planner' }).id,
  );
});
