import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';

import { fakeSessionsServer, HubHarness, rootId, stored } from '../testServer';
import { useTranscript } from './queries';

afterEach(cleanup);

const Words = (): ReactElement => {
  const transcript = useTranscript(rootId, false);
  return (
    <ul aria-label="Words">
      {(transcript.data?.messages ?? []).map((entry) => (
        <li key={entry.index}>{entry.type === 'message' ? entry.text : entry.type}</li>
      ))}
    </ul>
  );
};

test('Medium: a long transcript stopped loading at a page of only left-out image or file entries, so its rest never showed', async () => {
  const entries = [stored(0, 'user', 'First words'), stored(2_500, 'assistant', 'Last words')];
  const server = fakeSessionsServer({ [rootId]: entries }, { pageLimit: 1_000 });
  render(
    <HubHarness transport={server.transport} entry="/">
      <Words />
    </HubHarness>,
  );

  expect(await screen.findByText('Last words')).toBeDefined();
  expect(screen.getByText('First words')).toBeDefined();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});
