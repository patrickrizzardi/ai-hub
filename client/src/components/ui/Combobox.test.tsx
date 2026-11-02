import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { Combobox } from './Combobox';

afterEach(cleanup);

const options = [
  { value: 'reviewer', label: 'reviewer', detail: '3 agents' },
  { value: 'executor', label: 'executor', detail: '1 agent' },
];

// Bug: a typed name that already exists (in another letter case) offers "Create" and mints a second spelling of a role. Tier: High (data integrity: roles change what an agent loads).
test('a new name can be created, an existing one only picked', async () => {
  const user = userEvent.setup({ delay: null });
  const picked: Array<string> = [];
  const created: Array<string> = [];
  render(
    <Combobox
      aria-label="Roles"
      options={options}
      onSelect={(value) => picked.push(value)}
      onCreate={(name) => created.push(name)}
    />,
  );
  const input = screen.getByRole('combobox', { name: 'Roles' });

  await user.type(input, 'Reviewer');
  expect(screen.queryByRole('option', { name: /Create/ })).toBeNull();
  await user.keyboard('{Enter}');
  expect(picked).toEqual(['reviewer']);
  expect(created).toEqual([]);

  await user.type(input, 'planner');
  expect(screen.getByRole('option', { name: /Create planner/ })).toBeDefined();
  await user.keyboard('{Enter}');
  expect(created).toEqual(['planner']);
});
