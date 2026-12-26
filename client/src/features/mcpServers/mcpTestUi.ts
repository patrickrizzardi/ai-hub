import { screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';

import type { FakeMcpHub } from './testServer';

type User = ReturnType<typeof userEvent.setup>;

/** The last body a request of `method` and `path` carried. */
export const lastBody = (requests: FakeMcpHub['requests'], method: string, path: string): unknown =>
  requests.filter((request) => request.method === method && request.path === path).at(-1)?.body;

/**
 * Sets a field to `text` in one paste: typing a key or an address character by character is slow,
 * and these tests are about what a save sends.
 */
export const fill = async (user: User, field: HTMLElement, text: string): Promise<void> => {
  await user.click(field);
  await user.clear(field);
  await user.paste(text);
};

/** The card of a server, by its heading. */
export const cardOf = (name: string): HTMLElement =>
  // hidden: true, because an open dialog hides the page behind it from the accessibility tree
  within(screen.getByRole('region', { name: 'MCP servers', hidden: true })).getByRole('article', {
    name,
    hidden: true,
  });

/** Opens a server's Edit dialog from its card. */
export const openDialog = async (user: User, name: string): Promise<HTMLElement> => {
  await user.click(
    within(await waitFor(() => cardOf(name))).getByRole('button', { name: `Edit ${name}` }),
  );
  return screen.findByRole('dialog', { name: `Edit ${name}` });
};

/** A stand-in for window.open: every tab it opens is kept, so a test can see where each was sent. */
export interface OpenedTab {
  href: string;
  closed: boolean;
  readonly requested: string;
  opener: unknown;
}

export const stubWindowOpen = (): { readonly tabs: Array<OpenedTab>; restore: () => void } => {
  const tabs: Array<OpenedTab> = [];
  const original = window.open;
  window.open = ((address?: string | URL): unknown => {
    const tab: OpenedTab = {
      href: '',
      closed: false,
      requested: String(address ?? ''),
      opener: {},
    };
    tabs.push(tab);
    return {
      location: {
        set href(value: string) {
          tab.href = value;
        },
        get href(): string {
          return tab.href;
        },
      },
      close: () => {
        tab.closed = true;
      },
      set opener(value: unknown) {
        tab.opener = value;
      },
    };
  }) as typeof window.open;
  return {
    tabs,
    restore: () => {
      window.open = original;
    },
  };
};

export const openAddServer = async (user: User, buttonName: string): Promise<void> => {
  await user.click(await screen.findByRole('button', { name: buttonName }));
  await user.click(await screen.findByRole('radio', { name: 'MCP server' }));
};
