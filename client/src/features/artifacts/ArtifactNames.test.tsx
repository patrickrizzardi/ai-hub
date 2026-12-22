import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { TransportProvider } from '../library/api/http';
import type { Transport } from '../library/api/http';
import { ArtifactsPage } from './ArtifactsPage';
import { artifactRow } from './testRows';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Lists {
  readonly agents: () => Promise<Response>;
  readonly projects: () => Promise<Response>;
}

const hubWith = ({ agents, projects }: Lists): Transport => ({
  openSocket: null,
  fetch: async (input) => {
    const path = input.replace(/^\/api\/v1/, '');
    if (path === '/artifacts') {
      return json([artifactRow('0b0f1d6e-1111-4a11-8a11-000000000001', 'Pause all / Resume all')]);
    }
    if (path === '/agents') {
      return agents();
    }
    if (path === '/projects') {
      return projects();
    }
    return json({ error: `No fake route for ${path}` }, 404);
  },
});

const held = (): { readonly promise: Promise<void>; readonly release: () => void } => {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const Page = ({ transport }: { readonly transport: Transport }): ReactElement => (
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
    }
  >
    <TransportProvider transport={transport}>
      <MemoryRouter>
        <ArtifactsPage />
      </MemoryRouter>
    </TransportProvider>
  </QueryClientProvider>
);

afterEach(cleanup);

test('Medium: the list read a name still loading as "Unknown agent" / "Unknown project"; it says the name is loading until the lists answer', async () => {
  const agentsHeld = held();
  const projectsHeld = held();
  render(
    <Page
      transport={hubWith({
        agents: async () => {
          await agentsHeld.promise;
          return json([{ id: 3, name: 'Frontend Engineer' }]);
        },
        projects: async () => {
          await projectsHeld.promise;
          return json([{ id: 1, name: 'AI Hub' }]);
        },
      })}
    />,
  );

  expect((await screen.findAllByText('Loading the agent…')).length).toBeGreaterThan(0);
  expect(screen.getAllByText('Loading the project…').length).toBeGreaterThan(0);
  expect(screen.queryByText(/Unknown/)).toBeNull();

  agentsHeld.release();
  projectsHeld.release();
  expect((await screen.findAllByText('Frontend Engineer')).length).toBeGreaterThan(0);
  expect(screen.getAllByText('AI Hub').length).toBeGreaterThan(0);
  expect(screen.queryByText('Loading the agent…')).toBeNull();
});

test('Medium: a failed agent list read as "Unknown agent"; the list says the agent could not be loaded', async () => {
  render(
    <Page
      transport={hubWith({
        agents: async () =>
          Promise.resolve(json({ error: 'The agents table is unavailable.' }, 500)),
        projects: async () => Promise.resolve(json([{ id: 1, name: 'AI Hub' }])),
      })}
    />,
  );

  expect((await screen.findAllByText('Couldn’t load the agent')).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Unknown/)).toBeNull();
  expect((await screen.findAllByText('AI Hub')).length).toBeGreaterThan(0);
});
