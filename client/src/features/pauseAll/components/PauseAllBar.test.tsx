import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { ControlsPreview, ControlsSession } from '@shared/validation/AgentControls';
import type { PauseAllState } from '@shared/validation/PauseAll';

import type { SocketLike, Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import { PauseAllBar } from './PauseAllBar';

afterEach(cleanup);

const backendId = '00000000-0000-4000-8000-000000000044';
const plannerId = '00000000-0000-4000-8000-000000000031';
const startedAt = '2026-11-24T14:00:00.000Z';

const controlsSession = (
  sessionId: string,
  agentId: number,
  toolName: string,
): ControlsSession => ({
  sessionId,
  agentId,
  parentSessionId: null,
  state: 'running',
  toolCall: { id: `call-${agentId}`, name: toolName, label: 'bun run test', startedAt },
  runStartedAt: startedAt,
  unreadMessages: 4,
  pendingReports: 1,
  hold: null,
});

const preview: ControlsPreview = {
  scope: { kind: 'all' },
  at: '2026-11-24T14:01:42.000Z',
  sessions: [controlsSession(backendId, 44, 'Bash'), controlsSession(plannerId, 31, 'Read')],
};

const restState: PauseAllState = {
  allPaused: false,
  kind: null,
  pausedAt: null,
  toStop: 0,
  running: 2,
  held: 0,
  runningIds: [],
  runningByProject: [],
  pausedOwn: 0,
  ownPaused: [],
  sessions: [],
};

interface Rig {
  readonly user: ReturnType<typeof userEvent.setup>;
  readonly posts: Array<{ path: string; body: unknown }>;
  readonly watchFrames: Array<{ readonly type?: unknown }>;
}

const renderBar = (): Rig => {
  const posts: Rig['posts'] = [];
  const watchFrames: Rig['watchFrames'] = [];
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const transport: Transport = {
    fetch: async (input, init) => {
      await Promise.resolve();
      const path = new URL(input, 'http://hub.test').pathname.replace(/^\/api\/v1/, '');
      if (init?.method === 'POST') {
        posts.push({
          path,
          body: init.body === undefined ? undefined : JSON.parse(init.body as string),
        });
        return json(restState);
      }
      if (path === '/pause-all') return json(restState);
      if (path === '/agent-controls/preview') return json(preview);
      if (path === '/agents') {
        return json([
          {
            id: 44,
            name: 'Backend Builder',
            defaultModel: 'opus',
            defaultEffort: 'high',
            tools: [],
          },
          { id: 31, name: 'Planner', defaultModel: 'opus', defaultEffort: 'high', tools: [] },
        ]);
      }
      return json([]);
    },
    // the hub answers a controlsWatch frame with the target set's current preview
    openSocket: () => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: (data) => {
          const frame = JSON.parse(data) as { readonly type?: unknown };
          watchFrames.push(frame);
          if (frame.type === 'controlsWatch') {
            socket.onmessage?.({
              data: JSON.stringify({ type: 'controlsPreview', preview }),
            } as MessageEvent);
          }
        },
        close: () => undefined,
      };
      setTimeout(() => socket.onopen?.(new Event('open')), 0);
      return socket;
    },
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 0 } } })}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <PauseAllBar />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup({ delay: null }), posts, watchFrames };
};

// Medium tier (card #699, user flow): the network mocked at the HTTP boundary. Catches: Stop all that
// ignores "Let this finish" or sends it for the wrong agent, a dialog that never subscribes to the
// live list, and Kill that opens on its confirm button instead of Cancel.
test('Stop all sends the ticked agent as letFinish, and Kill opens with focus on Cancel', async () => {
  const { user, posts, watchFrames } = renderBar();

  // Stop all stays disabled until the bar has read that agents are running
  await screen.findByText('running', { exact: false, selector: 'span' });
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Stop all' }).getAttribute('aria-disabled'),
    ).toBeNull(),
  );
  await user.click(screen.getByRole('button', { name: 'Stop all' }));
  const stopDialog = await screen.findByRole('dialog', { name: /Stop 2 agents now/ });
  expect(watchFrames.some((frame) => frame.type === 'controlsWatch')).toBe(true);

  // rows follow the preview's order: Backend Builder first
  const [backendTick] = within(stopDialog).getAllByRole('checkbox', { name: /Let this finish/ });
  if (backendTick === undefined) throw new Error('the Stop dialog lists no Let this finish box');
  await user.click(backendTick);
  await user.click(within(stopDialog).getByRole('button', { name: /Stop 1 now, 1 after/ }));

  expect(posts).toEqual([{ path: '/pause-all/stop', body: { letFinish: [backendId] } }]);
  expect(screen.queryByRole('dialog')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Kill all' }));
  const killDialog = await screen.findByRole('dialog', { name: /Kill 2 agents/ });
  expect(within(killDialog).getByRole('button', { name: 'Cancel' })).toBe(
    document.activeElement as HTMLElement,
  );
  expect(posts).toHaveLength(1);
});
