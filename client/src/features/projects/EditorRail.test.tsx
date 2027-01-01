import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { BELOW_DESKTOP_QUERY } from '@/lib/useMediaQuery';

import { fakeProjectsServer, ProjectsHarness } from './testServer';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const railList = (): HTMLElement | null => screen.queryByRole('region', { name: 'Projects' });

test('Medium: the Editor opens with the rail closed behind its tab, the tab opens it, and the choice is kept (bug: the Editor opening with the project rail taking 248px it does not need; the tab not opening it again; the choice lost on the next visit; and another project tab losing its always-open rail)', async () => {
  const server = fakeProjectsServer();
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/editor" />);

  const tab = await screen.findByRole('button', { name: 'Show projects' });
  expect(tab.getAttribute('aria-expanded')).toBe('false');
  expect(railList()).toBeNull();

  await user.click(tab);
  expect(await screen.findByRole('region', { name: 'Projects' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Hide projects' }).getAttribute('aria-expanded')).toBe(
    'true',
  );
  expect(window.localStorage.getItem('editorRail')).toContain('"open":true');

  cleanup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/editor" />);
  expect(await screen.findByRole('button', { name: 'Hide projects' })).toBeTruthy();
  expect(railList()).toBeTruthy();
});

test('the other tabs keep the always-open rail and show no tab', async () => {
  const server = fakeProjectsServer();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  expect(await screen.findByRole('region', { name: 'Projects' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /projects$/ })).toBeNull();
});

test('the phone Sessions tab takes the page at screen height, so the project rail leaves and the composer can stay pinned (bug: the project page growing with a long chat, the composer below the fold)', async () => {
  const realMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({
    matches: query === BELOW_DESKTOP_QUERY,
    media: query,
    addEventListener: (): undefined => undefined,
    removeEventListener: (): undefined => undefined,
  })) as unknown as typeof globalThis.matchMedia;
  try {
    const server = fakeProjectsServer();
    render(<ProjectsHarness transport={server.transport} entry="/projects/1/sessions" />);
    expect(await screen.findByRole('region', { name: 'Sessions' })).toBeTruthy();
    expect(railList()).toBeNull();
  } finally {
    globalThis.matchMedia = realMatchMedia;
  }
});
