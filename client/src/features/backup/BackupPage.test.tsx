import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { BackupHarness, backupView, fakeBackupHub } from './testServer';

afterEach(cleanup);

const fill = async (
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
): Promise<void> => {
  await user.click(field);
  await user.clear(field);
  await user.paste(text);
};

// Bug: a key typed on this page is lost, sent in the wrong field, or stays on the page after the
// save (as text, as an input value, or pre-filled again on reload); a bad endpoint's refusal shows
// nowhere, or at the wrong field. Tier: Medium (the page's main flow, and a secret that must never come back).
test('the admin saves the settings, both keys show as set, and a reload shows no key', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeBackupHub();
  render(<BackupHarness transport={hub.transport} />);

  await screen.findByRole('heading', { name: 'Backups' });
  expect(screen.getByText('Never run')).toBeDefined();
  expect(screen.getAllByText(/^Not set\./)).toHaveLength(2);

  await fill(
    user,
    screen.getByRole('textbox', { name: 'Endpoint URL' }),
    'http://nyc3.example.com',
  );
  await fill(user, screen.getByRole('textbox', { name: 'Region' }), 'nyc3');
  await fill(user, screen.getByRole('textbox', { name: 'Bucket' }), 'hub-backups');
  await fill(user, screen.getByLabelText('Access key id'), 'DO00-example-key-id');
  await fill(user, screen.getByLabelText('Secret access key'), 'sealed-secret-value');
  await user.click(screen.getByRole('button', { name: 'Save' }));

  // the hub refuses the plain-http endpoint, and the refusal sits at the endpoint field
  const endpoint = screen.getByRole('textbox', { name: 'Endpoint URL' });
  await waitFor(() => expect(endpoint.getAttribute('aria-invalid')).toBe('true'));
  expect(screen.getByText(/Must be an https URL/)).toBeDefined();

  await fill(user, endpoint, 'https://nyc3.digitaloceanspaces.com');
  await user.click(screen.getByRole('button', { name: 'Save' }));

  const keys = await screen.findByRole('group', { name: 'Secret access key' });
  expect(within(keys).getByText(/set · sealed/)).toBeDefined();
  expect(
    within(screen.getByRole('group', { name: 'Access key id' })).getByText(/set · sealed/),
  ).toBeDefined();
  expect(hub.patches.at(-1)).toEqual({
    endpointUrl: 'https://nyc3.digitaloceanspaces.com',
    region: 'nyc3',
    bucket: 'hub-backups',
    accessKeyId: 'DO00-example-key-id',
    secretAccessKey: 'sealed-secret-value',
  });
  const everythingShown = (): string =>
    document.body.textContent +
    [...document.querySelectorAll('input')].map((input) => input.value).join(' ');
  expect(everythingShown()).not.toContain('sealed-secret-value');
  expect(everythingShown()).not.toContain('DO00-example-key-id');

  // a reload: the same values, the keys set, and no key text anywhere
  cleanup();
  render(<BackupHarness transport={hub.transport} />);
  const reloaded = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Bucket' });
  expect(reloaded.value).toBe('hub-backups');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Endpoint URL' }).value).toBe(
    'https://nyc3.digitaloceanspaces.com',
  );
  expect(screen.getByRole('group', { name: 'Access key id' })).toBeDefined();
  expect(everythingShown()).not.toContain('sealed-secret-value');
});

// Bug: a stored key is resent unchanged on every save, Replace sends nothing, or Clear leaves the
// key behind. Tier: Medium (write-only keys).
test('a set key is replaced, kept or cleared only when asked', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeBackupHub(backupView({ accessKeyIdSet: true, secretAccessKeySet: true }));
  render(<BackupHarness transport={hub.transport} />);

  const secret = await screen.findByRole('group', { name: 'Secret access key' });
  await user.click(within(secret).getByRole('button', { name: 'Replace' }));
  await fill(user, screen.getByLabelText('New secret access key'), 'second-secret');
  await user.click(
    within(screen.getByRole('group', { name: 'Access key id' })).getByRole('button', {
      name: 'Clear',
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(hub.patches).toHaveLength(1));
  expect(hub.patches[0]).toEqual({ secretAccessKey: 'second-secret', accessKeyId: null });
  await waitFor(() =>
    expect(screen.getByRole('group', { name: 'Secret access key' }).textContent).toContain(
      'set · sealed',
    ),
  );
  expect(document.body.textContent).not.toContain('second-secret');
  expect(screen.getByLabelText('Access key id')).toBeDefined();
});

// Bug: a non-admin sees the Backups sidebar entry, the page, or an error banner that says the
// feature exists. Tier: Medium (an admin-only page: it must not exist for anyone else).
test('a non-admin gets no Backups entry, and a direct visit shows nothing about backups', async () => {
  const hub = fakeBackupHub(backupView(), { admin: false });
  render(<BackupHarness transport={hub.transport} />);

  await screen.findByRole('heading', { name: 'Page not found' });
  expect(screen.queryByRole('link', { name: /Backups/ })).toBeNull();
  expect(screen.queryByRole('form', { name: 'Backup settings' })).toBeNull();
  expect(screen.queryByText(/backup/i)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

// Bug: the last run shows what the page loaded with until a reload, so a run that ends is not seen.
// Tier: Medium (live status over the websocket).
test('a pushed run status changes the last run with no reload, and keeps what was typed', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeBackupHub(backupView({ bucket: 'hub-backups' }));
  render(<BackupHarness transport={hub.transport} />);

  await screen.findByText('Never run');
  expect(screen.getByRole('link', { name: /Backups/ })).toBeDefined();
  await fill(user, screen.getByRole('textbox', { name: 'Region' }), 'ams3');

  const started = '2026-11-30T03:00:00.000Z';
  hub.push(
    backupView({
      bucket: 'hub-backups',
      status: {
        state: 'running',
        startedAt: started,
        finishedAt: null,
        durationMs: null,
        sizeBytes: null,
        bytesUploaded: null,
        lastSuccessSizeBytes: null,
        lastSuccessDurationMs: null,
        error: null,
        objectKey: null,
      },
    }),
  );
  await screen.findByText('Running');
  expect(screen.getByText('2026-11-30 03:00 UTC')).toBeDefined();

  hub.push(
    backupView({
      bucket: 'hub-backups',
      status: {
        state: 'failed',
        startedAt: started,
        finishedAt: '2026-11-30T03:00:08.200Z',
        durationMs: 8_200,
        sizeBytes: null,
        bytesUploaded: null,
        lastSuccessSizeBytes: null,
        lastSuccessDurationMs: null,
        error: 'AccessDenied: the key cannot write to the bucket',
        objectKey: null,
      },
    }),
  );
  await screen.findByText('Failed');
  expect(screen.getByText('AccessDenied: the key cannot write to the bucket')).toBeDefined();
  expect(screen.getByText('8.2s')).toBeDefined();
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Region' }).value).toBe('ams3');
});
