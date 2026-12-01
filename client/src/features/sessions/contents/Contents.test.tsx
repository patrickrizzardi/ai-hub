import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { SessionStream } from '../components/SessionStream';
import { createLiveStore } from '../logic/liveStore';
import { fakeSessionsServer, HubHarness, rootId, sessionEntry, stored } from '../testServer';
import { stubChatLayout } from './chatLayoutStub';
import { ContentsMenu } from './ContentsMenu';
import { ContentsOutline } from './ContentsOutline';
import type { ContentsModel } from './useContentsModel';

let removeLayoutStub = (): void => undefined;
beforeAll(() => {
  removeLayoutStub = stubChatLayout();
});
afterAll(() => removeLayoutStub());
afterEach(() => {
  cleanup();
  setSystemTime();
});

const turns = 100;

/** 100 turns of a question and a reply with one heading: 300 rows, past the window's 120. */
const longChat = (): Array<ReturnType<typeof stored>> =>
  Array.from({ length: turns }, (_, turn) => [
    stored(turn * 2, 'user', `Question ${turn}`),
    stored(turn * 2 + 1, 'assistant', `## Plan ${turn}\nDoing it.`),
  ]).flat();

const Chat = (): ReactElement => {
  const [model, setModel] = useState<ContentsModel | null>(null);
  return (
    <>
      <SessionStream
        session={sessionEntry(rootId)}
        tree={[sessionEntry(rootId)]}
        store={createLiveStore()}
        agentName={() => 'planner'}
        selectedAgentId=""
        onSelectAgent={() => undefined}
        onForceSend={() => undefined}
        onContents={setModel}
      />
      {model === null ? null : (
        <>
          <ContentsMenu model={model} />
          <ContentsOutline model={model} />
        </>
      )}
    </>
  );
};

const openChat = async (): Promise<{ scroller: HTMLElement; outline: HTMLElement }> => {
  const server = fakeSessionsServer({ [rootId]: longChat() }, { pageLimit: 1_000 });
  render(
    <HubHarness transport={server.transport} entry="/">
      <Chat />
    </HubHarness>,
  );
  const outline = await screen.findByRole('navigation', { name: 'Session contents' });
  const scroller = (
    await screen.findByText(`Plan ${turns - 1}`, { selector: 'h2' })
  ).closest<HTMLElement>('.overflow-auto');
  if (scroller === null) {
    throw new Error('the chat has no scroller');
  }
  return { scroller, outline };
};

const current = (outline: HTMLElement): string | undefined =>
  within(outline)
    .queryAllByRole('button')
    .find((entry) => entry.getAttribute('aria-current') === 'location')?.textContent ?? undefined;

// Bug: the contents list is not the chat's points, a click does not take the chat to the row (a row the
// window left out is never drawn), the current entry stays where it was while the reader scrolls, or the
// menu's search finds nothing / its Enter does not jump.
// Tier: Medium (the table of contents' user flow: outline, scroll-follow, menu).
test('the outline lists your messages and headings, jumps the chat, and follows the reader; the menu searches and jumps', async () => {
  const { scroller, outline } = await openChat();
  // opened at the end of the chat: the entry at the reader's place is a late one, and the early ones are listed
  await waitFor(() => expect(current(outline)).toMatch(/^(Question|Plan) 9\d$/));
  // the outline is windowed and follows the reader, so the early entries are out of it until it is scrolled up
  expect(within(outline).queryByRole('button', { name: 'Question 3' })).toBeNull();
  const entries = within(outline).getByRole('list');
  await act(async () => {
    entries.scrollTop = 0;
    fireEvent.scroll(entries);
    await Promise.resolve();
  });
  expect(within(outline).getByRole('button', { name: 'Question 3' })).toBeDefined();

  // a click on an early entry draws that part of the chat (it was out of the window) and marks it current
  await userEvent.click(within(outline).getByRole('button', { name: 'Plan 3' }));
  expect(await screen.findByText('Plan 3', { selector: 'h2' })).toBeDefined();
  expect(current(outline)).toBe('Plan 3');
  expect(screen.queryByText(`Plan ${turns - 1}`, { selector: 'h2' })).toBeNull();

  // scrolling on moves the current entry with the reader, once the click's hold has passed
  setSystemTime(Date.now() + 5_000);
  await act(async () => {
    scroller.scrollTop = scroller.scrollHeight;
    fireEvent.scroll(scroller);
    await Promise.resolve();
  });
  await waitFor(() => expect(current(outline)).toMatch(/^(Question|Plan) 9\d$/));

  // the menu: search, Enter jumps, and it closes
  await userEvent.click(screen.getByRole('button', { name: /^Contents/ }));
  const search = await screen.findByRole('combobox', { name: 'Find a message or heading' });
  await userEvent.type(search, 'plan 42');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  await userEvent.keyboard('{Enter}');
  expect(await screen.findByText('Plan 42', { selector: 'h2' })).toBeDefined();
  expect(screen.queryByRole('combobox')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Contents/ }));
  await userEvent.type(await screen.findByRole('combobox'), 'rebase');
  expect(screen.getByText('Nothing matches “rebase”.')).toBeDefined();
});
