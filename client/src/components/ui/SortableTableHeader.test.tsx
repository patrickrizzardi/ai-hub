import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import type { SortState } from '@/lib/sort';

import { SortableTableHeader } from './SortableTableHeader';

afterEach(cleanup);

const Harness = (): ReactElement => {
  const [sort, setSort] = useState<SortState | null>(null);
  return (
    <div role="row">
      <SortableTableHeader
        label="Name"
        sortKey="name"
        kind="text"
        sort={sort}
        onSortChange={setSort}
      />
      <SortableTableHeader
        label="Tokens"
        sortKey="tokens"
        kind="number"
        sort={sort}
        onSortChange={setSort}
      />
    </div>
  );
};

const sortOf = (name: string): string | null =>
  screen.getByRole('columnheader', { name }).getAttribute('aria-sort');

// Bug: clicking a header leaves the wrong column marked or the wrong direction (numbers must start high to low). Tier: Medium (every list sorts through it).
test('a click sorts the column, a second reverses it, another column takes over', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness />);
  expect(sortOf('Tokens')).toBe('none');

  await user.click(screen.getByRole('button', { name: /Tokens/ }));
  expect(sortOf('Tokens')).toBe('descending');

  await user.click(screen.getByRole('button', { name: /Tokens/ }));
  expect(sortOf('Tokens')).toBe('ascending');

  await user.click(screen.getByRole('button', { name: /Name/ }));
  expect(sortOf('Name')).toBe('ascending');
  expect(sortOf('Tokens')).toBe('none');
});
