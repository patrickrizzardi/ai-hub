import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { TransportProvider } from '../../library/api/http';
import { fakeSchedulerServer, jobRow } from '../testServer';
import { DeleteJobDialog } from './DeleteJobDialog';

afterEach(cleanup);

const dialogFor = (runs: number): void => {
  const job = jobRow(1, 'Dependency audit', { kind: 'daily', time: '07:30' });
  const server = fakeSchedulerServer([job], []);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={server.transport}>
        <DeleteJobDialog
          job={{ ...job, counts: { ...job.counts, runs } }}
          open
          onOpenChange={() => undefined}
          onDeleted={() => undefined}
        />
      </TransportProvider>
    </QueryClientProvider>,
  );
};

test('Low: the dialog says the job’s runs stay in History (bug: approved frame 12: the dialog saying the runs go with the job when they stay in History)', () => {
  dialogFor(8);
  expect(screen.getByText(/Its 8 runs stay in History and their sessions stay\./)).toBeTruthy();
  expect(document.body.textContent).not.toContain('go from History');
});

test('the dialog says so in the singular, and when the job has no runs', () => {
  dialogFor(1);
  expect(screen.getByText(/Its 1 run stays in History and its session stays\./)).toBeTruthy();
  cleanup();
  dialogFor(0);
  expect(screen.getByText(/It has no runs yet\./)).toBeTruthy();
});
