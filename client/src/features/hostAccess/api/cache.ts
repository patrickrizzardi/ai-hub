import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import type {
  HostCommandPage,
  HostCommandSummary,
  HostCommandView,
} from '@shared/validation/HostCommand';
import type { SshSettingsView } from '@shared/validation/Server';

import { removeRow, upsertLatestRow } from '../../library/api/cache';
import type { ServerRow, SshAccess, SshAccessView } from './types';

/** Every key the server-access screens cache under; one place, so a swap and a fetch never disagree. */
export const hostKeys = {
  all: ['hostAccess'] as const,
  /** The user's servers (GET /servers). */
  servers: ['hostAccess', 'servers'] as const,
  /** The user's SSH switch (GET /server-settings). */
  settings: ['hostAccess', 'settings'] as const,
  /** The command log, newest first, a page at a time (GET /host/commands). */
  commands: ['hostAccess', 'commands'] as const,
  /** One command with its output (GET /host/commands/:id). */
  command: (id: number) => ['hostAccess', 'command', id] as const,
  /** One agent's live ssh grants (GET /agents/:id/ssh-access). */
  access: (agentId: number) => ['hostAccess', 'access', agentId] as const,
  accessAll: ['hostAccess', 'access'] as const,
};

export const swapServer = (client: QueryClient, server: ServerRow): void => {
  client.setQueryData<Array<ServerRow>>(hostKeys.servers, (list) => upsertLatestRow(list, server));
};

export const dropServer = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<ServerRow>>(hostKeys.servers, (list) => removeRow(list, id));
};

export const swapSshSettings = (client: QueryClient, settings: SshSettingsView): void => {
  client.setQueryData<SshSettingsView>(hostKeys.settings, settings);
};

/** An agent's live grants after a write: the live base row, or none once it is revoked. */
export const swapSshAccess = (client: QueryClient, access: SshAccess): void => {
  client.setQueryData<SshAccessView>(hostKeys.access(access.agentId), (held) => {
    const live = access.revokedAt === null ? access : null;
    if (access.kind === 'layer') {
      return { base: held?.base ?? null, layer: live };
    }
    return { base: live, layer: held?.layer ?? null };
  });
};

const summaryOf = ({ output: _output, ...summary }: HostCommandView): HostCommandSummary => summary;

type CommandPages = InfiniteData<HostCommandPage, number | null>;

/**
 * A command the hub pushed (begun, or ended): its view is cached by id, and the list takes its
 * summary. A row the list holds is replaced in place. A row it does not hold is put at the top of
 * the first page when it is newer than everything loaded; one older than the loaded range is left
 * to the page that will read it. The list shows a new row only when the user asks (the log's "new
 * entries" button), so the table never jumps while it is read.
 */
export const swapCommand = (client: QueryClient, view: HostCommandView): void => {
  client.setQueryData<HostCommandView>(hostKeys.command(view.id), view);
  const summary = summaryOf(view);
  client.setQueryData<CommandPages>(hostKeys.commands, (held) => {
    if (held === undefined) {
      return undefined;
    }
    const known = held.pages.some((page) => page.commands.some((row) => row.id === view.id));
    if (known) {
      return {
        ...held,
        pages: held.pages.map((page) => ({
          ...page,
          commands: page.commands.map((row) => (row.id === view.id ? summary : row)),
        })),
      };
    }
    const [first, ...rest] = held.pages;
    const loadedIds = held.pages.flatMap((page) => page.commands.map((row) => row.id));
    if (first === undefined || view.id < Math.max(...loadedIds, 0)) {
      return held;
    }
    return { ...held, pages: [{ ...first, commands: [summary, ...first.commands] }, ...rest] };
  });
};
