import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, jest, test } from 'bun:test';

import { fakeServicesServer, instanceOf, ServicesHarness } from './testServer';

afterEach(cleanup);

const postgres = async (): Promise<HTMLElement> =>
  screen.findByRole('article', { name: 'Postgres' });

// Bug: the hub's refusal to switch off a service projects attach is swallowed (the switch looks off
// though the service still runs, or nothing says which projects hold it), or a typed tag naming
// another image is sent to the hub, or an added version lands after the old default so new
// attachments keep the older one. Tier: Medium (the catalog card's flow, with its two refusals).
test('the switch shows the refusal naming the projects, Add version refuses another image then adds the newest first, and the last version has no Remove', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);

  const card = await postgres();
  const toggle = within(card).getByRole('switch', { name: /Postgres/ });
  await user.click(toggle);
  const refusal = await within(card).findByRole('alert');
  expect(refusal.textContent).toBe(
    'Postgres cannot be switched off while ai-hub and Storefront attach it. Remove those attachments first.',
  );
  expect(toggle.getAttribute('aria-checked')).toBe('true');

  await user.click(within(card).getByRole('button', { name: 'Add version' }));
  const dialog = screen.getByRole('dialog', { name: 'Add a Postgres version' });
  const field = within(dialog).getByRole('textbox', { name: 'Tag' });
  await user.type(field, 'bitnami/postgresql:17');
  expect((await within(dialog).findByRole('alert')).textContent).toContain(
    'That names another image.',
  );
  expect(within(dialog).getByRole('button', { name: 'Add version' }).hasAttribute('disabled')).toBe(
    true,
  );

  await user.clear(field);
  await user.type(field, '18');
  expect(within(dialog).getByText('18 becomes the default.')).toBeDefined();
  await user.click(within(dialog).getByRole('button', { name: 'Add version' }));

  const patches = server.requests.filter((request) => request.method === 'PATCH');
  expect(patches.at(-1)).toEqual({
    method: 'PATCH',
    path: '/services/postgres',
    body: { allowedVersions: ['18', '17', '16'] },
  });
  expect(await within(card).findByRole('button', { name: 'Remove 18' })).toBeDefined();
  expect(screen.queryByRole('dialog')).toBeNull();

  await user.click(within(card).getByRole('button', { name: 'Remove 18' }));
  await waitFor(() => expect(within(card).queryByRole('button', { name: 'Remove 18' })).toBeNull());
  await user.click(within(card).getByRole('button', { name: 'Remove 17' }));
  await waitFor(() => expect(within(card).queryByRole('button', { name: 'Remove 17' })).toBeNull());
  expect(within(card).queryByRole('button', { name: 'Remove 16' })).toBeNull();
});

// Bug: Wipe data is offered on an instance two sessions are using (losing their data mid-turn) or
// is blocked with no reason, Stop is blocked under a lease, the wipe confirm does not say which
// databases go, a start's end pushed over the socket never reaches the row, or the action's answer
// is not swapped in. Tier: Medium (the instance row's flow, with the blocked wipe).
test('a held instance can stop but not wipe, a free one wipes after a confirm naming its databases, and a pushed end lands on the row', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);

  await postgres();
  const held = screen.getByRole('row', { name: 'Storefront' });
  const blocked = within(held).getByRole('button', { name: 'Wipe data Storefront, unavailable' });
  expect(blocked.getAttribute('aria-disabled')).toBe('true');
  expect(blocked.getAttribute('aria-description')).toBe(
    '2 sessions are using it: Storefront lead and Checkout fixer. Wipe it when they end.',
  );
  await user.click(within(held).getByRole('button', { name: 'Stop Storefront' }));
  expect(await within(held).findByText('Stopping')).toBeDefined();
  expect(server.requests.at(-1)).toMatchObject({
    method: 'POST',
    path: '/service-instances/1/stop',
  });

  const free = screen.getByRole('row', { name: 'ai-hub' });
  await user.click(within(free).getByRole('button', { name: 'Wipe data ai-hub' }));
  const confirm = screen.getByRole('dialog', { name: "Wipe the data in ai-hub's Postgres 17?" });
  expect(within(confirm).getByText('ai_hub, ai_hub_test')).toBeDefined();
  expect(server.requests.some((request) => request.path.endsWith('/wipe'))).toBe(false);
  await user.click(within(confirm).getByRole('button', { name: 'Wipe Postgres 17' }));
  expect(await within(free).findByText('Stopping')).toBeDefined();
  expect(server.requests.at(-1)).toMatchObject({
    method: 'POST',
    path: '/service-instances/2/wipe',
  });
  expect(screen.queryByRole('dialog')).toBeNull();

  act(() => {
    server.push({
      type: 'rowUpdated',
      kind: 'serviceInstance',
      row: instanceOf(2, 2, {
        state: 'failed',
        // as the hub stores it: the reason, then the container's last lines
        failure: 'Its health check failed\nFATAL: database files are incompatible with server',
        updatedAt: '2026-11-03T12:00:00.000Z',
      }),
    });
  });
  const failed = await screen.findByRole('row', { name: 'ai-hub' });
  expect(within(failed).getByText('Failed')).toBeDefined();
  expect(screen.getByText('Postgres did not start: its health check failed.')).toBeDefined();
  expect(screen.getByRole('region', { name: 'ai-hub last lines' }).textContent).toContain(
    'FATAL: database files are incompatible with server',
  );
});

// Bug: a start past its window never shows as Recovering, its log never opens or shows each push's
// ten lines again instead of adding the new ones, Pause does not hold the view or loses count of
// what came since, Stop stays blocked while it recovers (the hub would wait out the cap), or a start
// that failed at the limit loses the lines it had and offers no Start. Tier: Medium (the recovering
// row's flow, through the real socket and cache code).
test('a recovering start opens its log, pauses and resumes with the new lines counted, and keeps its lines when it fails at the limit', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);
  await postgres();
  const since = new Date(Date.now() - 192_000).toISOString();
  // each report of one start is later than the last (the hub's elapsedMs counts up)
  let elapsedMs = 185_000;
  const recovering = (logLines: Array<string>, at: string): void => {
    elapsedMs += 5_000;
    act(() => {
      server.push({
        type: 'rowUpdated',
        kind: 'serviceInstance',
        row: instanceOf(1, 1, {
          state: 'starting',
          leases: 2,
          recovery: { since, elapsedMs, logLines },
          updatedAt: at,
        }),
      });
    });
  };
  recovering(
    [
      'LOG:  database system was not properly shut down; automatic recovery in progress',
      'LOG:  redo in progress, elapsed time: 10.00 s',
    ],
    '2026-11-02T13:00:00.000Z',
  );

  const row = await screen.findByRole('row', { name: 'Storefront' });
  expect(within(row).getByText('Recovering')).toBeDefined();
  expect(within(row).getByText('of up to 1 hour')).toBeDefined();
  expect(screen.getByRole('link', { name: '1 recovering' })).toBeDefined();
  expect(
    screen.getByText(
      'Postgres is replaying its log after a crash. This can take several minutes; it is working, not stuck.',
    ),
  ).toBeDefined();
  const stop = within(row).getByRole('button', { name: 'Stop Storefront' });
  expect(stop.getAttribute('aria-disabled')).toBeNull();
  const log = screen.getByRole('log', { name: 'Storefront log lines' });
  expect(log.textContent).toContain('redo in progress, elapsed time: 10.00 s');

  await user.click(screen.getByRole('button', { name: 'Pause the log' }));
  // the next push repeats the line already shown and brings two new ones
  recovering(
    [
      'LOG:  redo in progress, elapsed time: 10.00 s',
      'LOG:  redo in progress, elapsed time: 20.00 s',
      'LOG:  redo in progress, elapsed time: 30.00 s',
    ],
    '2026-11-02T13:00:00.000Z',
  );
  expect(await screen.findByText('Paused · 2 new lines since you paused')).toBeDefined();
  expect(log.textContent).not.toContain('20.00 s');

  await user.click(screen.getByRole('button', { name: 'Jump to latest' }));
  expect(screen.getByText('Following new lines')).toBeDefined();
  expect(log.textContent.match(/elapsed time: 10\.00 s/g)).toHaveLength(1);
  expect(log.textContent).toContain('elapsed time: 30.00 s');

  act(() => {
    server.push({
      type: 'rowUpdated',
      kind: 'serviceInstance',
      row: instanceOf(1, 1, {
        state: 'failed',
        failure:
          'It was still starting after 600 s, the longest the hub waits\nLOG:  redo in progress, elapsed time: 590.00 s',
        updatedAt: '2026-11-03T12:00:00.000Z',
      }),
    });
  });
  const failed = await screen.findByRole('row', { name: 'Storefront' });
  expect(within(failed).getByText(/^Still recovering at the 10 min limit · /)).toBeDefined();
  const lines = screen.getByRole('region', { name: 'Storefront last lines' });
  expect(lines.textContent).toContain('elapsed time: 590.00 s');
  expect(lines.textContent).toContain('The 10-minute limit ran out: the hub stopped it here');
  const start = within(failed).getByRole('button', { name: 'Start Storefront' });
  expect(start.getAttribute('aria-disabled')).toBeNull();
});

/** What the dialog's live regions read now: the lookup's line, and the foot's (empty here). */
const spoken = (dialog: HTMLElement): string =>
  within(dialog)
    .getAllByRole('status')
    .map((region) => region.textContent)
    .join('');

const addVersion = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await user.click(within(await postgres()).getByRole('button', { name: 'Add version' }));
  return screen.getByRole('dialog', { name: 'Add a Postgres version' });
};

// Bug: the dialog says a tag is on the registry before or without asking, lets a tag the registry
// lacks be added (its first start fails minutes later), blocks a tag the registry could not be asked
// about (a registry down stops the owner), names no registry, or loses the hub's versionNotFound
// when the save's lookup finds a tag the check could not ask about. Tier: Medium (the Add version
// dialog's lookup states, through the real HTTP calls).
test('Add version says a tag is on Docker Hub, refuses one it lacks, and allows one it could not ask about', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);
  const dialog = await addVersion(user);
  // the form opens on its field
  const field = within(dialog).getByRole('textbox', { name: 'Tag' });
  expect(document.activeElement).toBe(field);
  const add = within(dialog).getByRole('button', { name: 'Add version' });

  await user.type(field, '18');
  await waitFor(() =>
    expect(spoken(dialog)).toBe(
      'postgres:18 is on Docker Hub. It is pulled the first time an instance needs it.',
    ),
  );
  expect(add.hasAttribute('disabled')).toBe(false);

  await user.clear(field);
  await user.type(field, '17.9.9');
  expect((await within(dialog).findByRole('alert')).textContent).toBe(
    'postgres:17.9.9 isn’t on Docker Hub. Check the tag on the image’s page, then try again.',
  );
  expect(add.hasAttribute('disabled')).toBe(true);

  await user.clear(field);
  await user.type(field, '19');
  await waitFor(() =>
    expect(spoken(dialog)).toBe(
      'Could not check right now. It is pulled the first time an instance needs it.',
    ),
  );
  expect(add.hasAttribute('disabled')).toBe(false);

  // one the registry could not be asked about, which the save's own lookup finds missing: the hub's
  // refusal shows at the field and the dialog stays
  await user.clear(field);
  await user.type(field, '20');
  await waitFor(() => expect(spoken(dialog)).toContain('Could not check right now.'));
  await user.click(add);
  expect((await within(dialog).findByRole('alert')).textContent).toBe(
    'Postgres 20 isn\'t on Docker Hub: Docker Hub has no postgres image tagged "20". Check the version for a typo; nothing was saved.',
  );
  expect(field.getAttribute('aria-invalid')).toBe('true');
});

// Bug: a late answer for a tag typed earlier replaces the line for the tag in the field (a missing
// tag shown as there, or the reverse), or a tag the field refuses is sent to the hub. Tier: Medium
// (the lookup's ordering and its client-side gate).
test('Add version ignores a late answer for an earlier tag, and never sends a tag the field refuses', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);
  const dialog = await addVersion(user);
  const field = within(dialog).getByRole('textbox', { name: 'Tag' });
  const checks = (): Array<unknown> =>
    server.requests.filter((request) => request.path.endsWith('/check-version'));

  await user.type(field, 'bitnami/postgresql:17');
  expect((await within(dialog).findByRole('alert')).textContent).toContain(
    'That names another image.',
  );
  expect(checks()).toEqual([]);

  const release = server.holdCheck('17.9.9');
  await user.clear(field);
  await user.type(field, '17.9.9');
  await waitFor(() => expect(checks()).toHaveLength(1));
  await user.clear(field);
  await user.type(field, '18');
  await waitFor(() => expect(spoken(dialog)).toContain('postgres:18 is on Docker Hub'));
  release();
  await act(async () => {
    await Promise.resolve();
  });
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(spoken(dialog)).toContain('postgres:18 is on Docker Hub');
});

/** Moves the fake clock `ms` on, then lets the answers and renders it set off land. */
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    // a fetch's answer and the query's notices take a few turns of the event loop each
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

// Bug: an answer for a tag typed before the field held still shows under the tag typed after it (a
// tag the registry lacks shown as there), since the lookup for the newer tag has not been asked yet.
// With the test delay at 0 the newer tag is asked at once, so only the real 400 ms pause shows it.
// Tier: Medium (the lookup's ordering, on a fake clock).
test('Add version shows no answer under a tag the field has not held still on yet', async () => {
  jest.useFakeTimers();
  try {
    const server = fakeServicesServer();
    render(<ServicesHarness transport={server.transport} debounce={null} />);
    await tick(0);
    fireEvent.click(within(await postgres()).getByRole('button', { name: 'Add version' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a Postgres version' });
    const field = within(dialog).getByRole('textbox', { name: 'Tag' });
    const release = server.holdCheck('18');
    fireEvent.change(field, { target: { value: '18' } });
    await tick(400);
    fireEvent.change(field, { target: { value: '19' } });
    // the answer for 18 lands while the field still waits to ask about 19
    release();
    await tick(0);
    await tick(0);
    expect(spoken(dialog)).toBe('Checking postgres:19…');
    await tick(400);
    await tick(0);
    expect(spoken(dialog)).toBe(
      'Could not check right now. It is pulled the first time an instance needs it.',
    );
  } finally {
    jest.useRealTimers();
  }
});

// Bug: the wipe confirm lets the owner wipe before it knows which databases go, or says nothing
// while the list of attachments is loading. Tier: Medium (the wipe confirm's gate).
test('the wipe confirm holds Wipe until the list of databases is in, then names them', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  const release = server.holdAttachments();
  render(<ServicesHarness transport={server.transport} />);
  await postgres();
  await user.click(screen.getByRole('button', { name: 'Wipe data instance 2' }));
  const confirm = screen.getByRole('dialog', { name: /^Wipe the data in .*Postgres 17\?$/ });
  expect(spoken(confirm)).toBe(
    'Reading which databases it holds. Wipe waits until the list is here.',
  );
  const wipe = within(confirm).getByRole('button', { name: 'Wipe Postgres 17' });
  expect(wipe.getAttribute('aria-disabled')).toBe('true');
  await user.click(wipe);
  expect(server.requests.some((request) => request.path.endsWith('/wipe'))).toBe(false);

  release();
  await waitFor(() => expect(confirm.textContent).toContain('ai_hub, ai_hub_test'));
  expect([spoken(confirm), wipe.getAttribute('aria-disabled')]).toEqual(['', 'false']);
});

// Bug: a list of attachments that could not be read leaves the wipe confirm naming no databases, or
// lets Wipe go without saying why it waits. Tier: Medium (the wipe confirm's failed read).
test('the wipe confirm says when the list of databases could not be read, and keeps Wipe held', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer({ attachmentsFail: true });
  render(<ServicesHarness transport={server.transport} />);
  await postgres();
  await user.click(screen.getByRole('button', { name: 'Wipe data instance 2' }));
  const confirm = screen.getByRole('dialog', { name: /^Wipe the data in .*Postgres 17\?$/ });
  await waitFor(() => expect(spoken(confirm)).toContain('could not be read'));
  const wipe = within(confirm).getByRole('button', { name: 'Wipe Postgres 17' });
  expect(wipe.getAttribute('aria-disabled')).toBe('true');
  await user.click(wipe);
  expect(server.requests.some((request) => request.path.endsWith('/wipe'))).toBe(false);
});

// Bug: a Settings › Services link to an instance's row (an attachment's See why, the Attach wait)
// lands at the top of the page: nothing scrolls to the hash once the page has loaded, or the row it
// names carries no anchor because it is not failed. Tier: Medium (the links into this page).
test('a #service-instance link scrolls to its row once the page has loaded, failed or not', async () => {
  const scrolled: Array<string> = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this.id);
  };
  try {
    const server = fakeServicesServer();
    render(
      <ServicesHarness
        transport={server.transport}
        entry="/settings/services#service-instance-2"
      />,
    );
    expect(scrolled).toEqual([]);
    await postgres();
    await waitFor(() => expect(scrolled).toEqual(['service-instance-2']));
    expect(screen.getByRole('row', { name: 'ai-hub' }).id).toBe('service-instance-2');
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

// Bug: focus falls to the page at a swap: the idle timeout's Edit opens a strip without focusing its
// field, its Cancel closes it with focus nowhere, and a pressed Stop is disabled under the focus.
// Tier: Medium (keyboard flow of the Settings rows).
test('the idle editor takes focus and gives it back to Edit, and a pressed Stop keeps it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeServicesServer();
  render(<ServicesHarness transport={server.transport} />);
  await postgres();
  await user.click(screen.getByRole('button', { name: 'Edit Idle timeout' }));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New value' }));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Idle timeout' }));

  await user.click(screen.getByRole('button', { name: 'Stop Storefront' }));
  const pressed = await screen.findByRole('button', { name: 'Start Storefront' });
  expect([pressed.getAttribute('aria-disabled'), document.activeElement]).toEqual([
    'true',
    pressed,
  ]);
});
