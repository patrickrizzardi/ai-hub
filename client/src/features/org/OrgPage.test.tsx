import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, expect, test } from 'bun:test';
import { useLocation, useNavigate } from 'react-router';

import { fakeSessionsServer, HubHarness } from '@/features/sessions/testServer';

import { OrgPage } from './OrgPage';

afterEach(cleanup);

// stands in for the browser's Back and Forward buttons, and shows the address
const History = (): ReactElement => {
  const navigate = useNavigate();
  const { search } = useLocation();
  return (
    <>
      <button type="button" onClick={() => void navigate(-1)}>
        Back
      </button>
      <button type="button" onClick={() => void navigate(1)}>
        Forward
      </button>
      <output aria-label="Address">{search}</output>
    </>
  );
};

const openPage = (entry: string): void => {
  render(
    <HubHarness transport={fakeSessionsServer().transport} entry={entry}>
      <>
        <History />
        <OrgPage />
      </>
    </HubHarness>,
  );
};

const checkedView = (): string | undefined =>
  screen.getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')
    ?.textContent;

// Bug: the org chart opens on Running, or Design is no longer kept as "no ?view", so a link to the
// page, Back and Forward land on the wrong view. Tier: Medium (the page's view in the address).
test('the page opens on Design, Running is ?view=running, and Back and Forward move between them', async () => {
  const user = userEvent.setup();
  openPage('/org');
  expect(checkedView()).toBe('Design');

  await user.click(screen.getByRole('radio', { name: 'Running' }));
  expect(checkedView()).toBe('Running');
  expect(screen.getByLabelText('Address').textContent).toBe('?view=running');

  await user.click(screen.getByRole('radio', { name: 'Design' }));
  expect(checkedView()).toBe('Design');
  expect(screen.getByLabelText('Address').textContent).toBe('');

  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(checkedView()).toBe('Running');
  await user.click(screen.getByRole('button', { name: 'Forward' }));
  expect(checkedView()).toBe('Design');
});

test('a link to ?view=running opens Running', () => {
  openPage('/org?view=running');
  expect(checkedView()).toBe('Running');
});
