import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { ToolchainsPage } from './ToolchainsPage';
import type { ToolchainsServer } from './testServer';
import { fakeToolchainsServer, ToolchainsHarness } from './testServer';

afterEach(cleanup);

type User = ReturnType<typeof userEvent.setup>;

const card = async (name: string): Promise<HTMLElement> => screen.findByRole('article', { name });

/** Types `version` into the open dialog's field. */
const typeVersion = async (user: User, dialog: HTMLElement, version: string): Promise<void> => {
  const field = within(dialog).getByRole('textbox', { name: 'Version' });
  await user.clear(field);
  await user.click(field);
  await user.paste(version);
};

/** The text of the dialog's status line, once the lookup has answered. */
const looked = async (dialog: HTMLElement, text: string): Promise<void> => {
  await waitFor(() =>
    expect(
      within(dialog)
        .getAllByRole('status')
        .map((region) => region.textContent)
        .join(''),
    ).toBe(text),
  );
};

const addButton = (dialog: HTMLElement): HTMLElement =>
  within(dialog).getByRole('button', { name: 'Add version' });

/**
 * Go goes on; a version go.dev does not list is refused at the field before anything is saved, one
 * it lists is checked and then saved, and one it could not be asked about is saved unchecked.
 */
const turnOnAndAdd = async (user: User, server: ToolchainsServer): Promise<HTMLElement> => {
  const go = await card('Go');
  await user.click(within(go).getByRole('switch', { name: /^Go/ }));
  expect(server.requests.at(-1)).toEqual({
    method: 'PATCH',
    path: '/toolchains/go',
    body: { enabled: true },
  });

  await user.click(await within(go).findByRole('button', { name: 'Add version' }));
  const dialog = screen.getByRole('dialog', { name: 'Add a Go version' });
  await typeVersion(user, dialog, '1.99.9');
  expect((await within(dialog).findByRole('alert')).textContent).toBe(
    'Go 1.99.9 isn’t on go.dev. Check the number on the releases page, then try again.',
  );
  expect(addButton(dialog).hasAttribute('disabled')).toBe(true);
  expect(server.requests.some(({ path }) => path === '/toolchains/go/versions')).toBe(false);

  await typeVersion(user, dialog, '1.23.3');
  await looked(dialog, 'Go 1.23.3 is on go.dev.');
  expect(within(dialog).queryByRole('alert')).toBeNull();
  await user.click(addButton(dialog));
  expect(await within(go).findByRole('row', { name: 'Go 1.23.3' })).toBeDefined();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(go).getByRole('row', { name: 'Go 1.23.3' }).textContent).toContain('Not installed');

  await user.click(within(go).getByRole('button', { name: 'Add version' }));
  const unchecked = screen.getByRole('dialog', { name: 'Add a Go version' });
  await typeVersion(user, unchecked, '1.23.4');
  await looked(unchecked, 'Couldn’t reach go.dev to check Go 1.23.4 right now.');
  expect(unchecked.textContent).toContain('It is saved without the check.');
  expect(addButton(unchecked).hasAttribute('disabled')).toBe(false);
  await user.click(addButton(unchecked));
  expect(await within(go).findByRole('row', { name: 'Go 1.23.4' })).toBeDefined();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(go).getByRole('row', { name: 'Go 1.23.4' }).textContent).toContain(
    'Not checked yet',
  );
  return go;
};

/**
 * An install the hub ends after its answer arrives by push: installing, then failed with its
 * reason, then retried.
 */
const installEnds = async (
  user: User,
  server: ToolchainsServer,
  go: HTMLElement,
): Promise<void> => {
  const push = (change: Parameters<ToolchainsServer['setVersion']>[2]): void => {
    act(() => {
      server.push({
        type: 'rowUpdated',
        kind: 'toolchain',
        row: server.setVersion('go', '1.23.3', change),
      });
    });
  };
  push({ state: 'installing' });
  expect(await within(go).findByRole('progressbar', { name: 'Go 1.23.3 install' })).toBeDefined();
  expect(screen.getByRole('status', { name: 'Versions' }).textContent).toContain('1 installing');

  push({
    state: 'failed',
    failure: {
      code: 'checksumMismatch',
      message: 'Expected sha256 aaaa\nGot sha256 bbbb',
      at: new Date().toISOString(),
    },
  });
  const failed = await within(go).findByRole('row', { name: 'Go 1.23.3' });
  expect(failed.textContent).toContain('Checksum mismatch · just now');
  expect(screen.getByText(/Expected sha256 aaaa/)).toBeDefined();
  expect(
    screen.getByText(
      'Retry downloads it again; if the two checksums differ again, don’t use this version.',
    ),
  ).toBeDefined();
  expect(screen.getByRole('link', { name: '1 failed' })).toBeDefined();

  await user.click(within(failed).getByRole('button', { name: 'Retry Go 1.23.3' }));
  expect(server.requests.at(-1)).toMatchObject({
    method: 'POST',
    path: '/toolchains/go/versions/1.23.3/install',
  });
  expect(await within(go).findByRole('progressbar', { name: 'Go 1.23.3 install' })).toBeDefined();
};

/** The image's tools list the versions the hub read, and a tool it could not read says why. */
const readImageTools = async (): Promise<void> => {
  const tools = await screen.findByRole('region', { name: 'Built into the image' });
  expect(within(tools).getByRole('switch', { name: /^Bun/ }).textContent).toContain('1.4.9');
  expect(within(tools).getByRole('switch', { name: /^ImageMagick/ }).textContent).toContain(
    '7.1.1-43',
  );
  const curl = within(tools).getByRole('switch', { name: /^curl/ }).textContent;
  expect(curl).toContain('curl was not found in the image');
  expect(curl).not.toContain('8.14.1');
};

/** What Node says when projects pick it and a session holds a version: each refusal in words. */
const readRefusals = async (user: User): Promise<void> => {
  const node = await card('Node');
  const held = within(node).getByRole('row', { name: 'Node 22.11.0' });
  const blocked = within(held).getByRole('button', {
    name: 'Remove from list Node 22.11.0, unavailable',
  });
  expect(blocked.getAttribute('aria-description')).toBe(
    'Storefront and Game server pick 22.11.0, so it can’t leave the list. Take it off their Toolchains tab first.',
  );
  // a running session holds it, so its files stay: the hub names the session
  await user.click(within(held).getByRole('button', { name: 'Remove files Node 22.11.0' }));
  expect((await within(held).findByRole('alert')).textContent).toBe(
    '1 running session uses Node.js 22.11.0: Storefront lead. Remove its files when it ends.',
  );
  // the switch cannot go off while projects pick it, and the refusal names them as links
  await user.click(within(node).getByRole('switch', { name: /^Node/ }));
  const refusal = await screen.findByText(/Node can’t be turned off/);
  expect(refusal.textContent).toBe(
    'Node can’t be turned off: Storefront and Game server pick versions of it. Take Node off their Toolchains tab, then try again.',
  );
  expect(within(refusal).getByRole('link', { name: 'Storefront' }).getAttribute('href')).toBe(
    '/projects/1/toolchains',
  );
  expect(within(node).getByRole('switch', { name: /^Node/ }).getAttribute('aria-checked')).toBe(
    'true',
  );
  // files nobody holds go at once, and the row says what was freed
  const free = within(node).getByRole('row', { name: 'Node 20.18.1' });
  await user.click(within(free).getByRole('button', { name: 'Remove files Node 20.18.1' }));
  expect(
    await within(free).findByText('Files removed · 198 MB freed. The next use downloads it again.'),
  ).toBeDefined();
};

const renderPage = (): ToolchainsServer => {
  const server = fakeToolchainsServer();
  render(
    <ToolchainsHarness transport={server.transport}>
      <ToolchainsPage />
    </ToolchainsHarness>,
  );
  return server;
};

// Bug: an owner turns a toolchain on and adds a version, and the screen (a) saves a version the
// vendor does not list or says nothing about why, or only says so after saving, (b) offers Add on a
// version the check refused, or saves one the vendor could not be asked about without having said
// so first, or (c) never shows an install the hub finished or failed after the answer (the push),
// or shows a failure with no reason.
// Tier: Medium (the Settings page's flow, with its pushed install states). One test with the
// refusals below would pass the suite's 2.5 s limit when the suite runs in parallel.
test('Settings › Toolchains: switch on, add a version (refused, saved, saved unchecked), and see an install end by push', async () => {
  const user = userEvent.setup({ delay: null });
  const server = renderPage();

  const go = await turnOnAndAdd(user, server);
  await installEnds(user, server, go);
});

// Bug: the screen (d) hides why a version cannot leave the list or lose its files, or shows the
// hub's log wording instead of the page's words, or (e) shows image-tool versions the hub did not
// report, or hides why one could not be read.
// Tier: Medium (the Settings page's refusals and its image tools).
test('Settings › Toolchains: read each refusal in words and the image tools the hub reported', async () => {
  const user = userEvent.setup({ delay: null });
  renderPage();

  await readRefusals(user);
  await readImageTools();
});
