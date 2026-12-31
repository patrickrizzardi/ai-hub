import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import type {
  HostCommandOutputChunk,
  HostCommandPage,
  HostCommandShow,
  HostCommandSummary,
  HostCommandView,
} from '@shared/validation/HostCommand';
import type { SshSettingsView } from '@shared/validation/Server';

import { upsertRow } from '@/lib/upsertRow';
import { removeRow, upsertLatestRow } from '../../library/api/cache';
import type { AccessRequest } from '../logic/accessRequest';
import type { ServerRow, SshAccess, SshAccessLive } from './types';

/** Every key the server-access screens cache under; one place, so a swap and a fetch never disagree. */
export const hostKeys = {
  all: ['hostAccess'] as const,
  /** The user's servers (GET /servers). */
  servers: ['hostAccess', 'servers'] as const,
  /** The user's SSH switch (GET /server-settings). */
  settings: ['hostAccess', 'settings'] as const,
  /** Every variant of the command log, newest first, a page at a time (GET /host/commands). */
  commands: ['hostAccess', 'commands'] as const,
  /** One variant of it: commands and requests, commands only, or requests only (`?show=`). */
  commandsShown: (show: HostCommandShow) => ['hostAccess', 'commands', show] as const,
  /** One command with its output (GET /host/commands/:id). */
  command: (id: number) => ['hostAccess', 'command', id] as const,
  /** One agent's live ssh grants (GET /agents/:id/ssh-access). */
  access: (agentId: number) => ['hostAccess', 'access', agentId] as const,
  accessAll: ['hostAccess', 'access'] as const,
  /** The ssh access requests of one session's chat (GET /sessions/:id/ssh-access-requests). */
  sessionRequests: (sessionId: string) => ['hostAccess', 'requests', sessionId] as const,
  /** One agent's "can ask for SSH access" setting (GET /agents/:id/ssh-request-setting). */
  requestSetting: (agentId: number) => ['hostAccess', 'requestSetting', agentId] as const,
};

/**
 * An access request the hub answered with or pushed, whole, put into its session's chat list when
 * that list is held: in place of the request with its id, or at the end when it is new. A list not
 * loaded yet stays unloaded; its first read holds the request.
 */
export const swapAccessRequest = (client: QueryClient, request: AccessRequest): void => {
  const sessionId = request.proposerSessionId;
  if (sessionId === null) {
    return;
  }
  client.setQueryData<Array<AccessRequest>>(hostKeys.sessionRequests(sessionId), (list) =>
    upsertRow(list, request),
  );
};

export const swapServer = (client: QueryClient, server: ServerRow): void => {
  client.setQueryData<Array<ServerRow>>(hostKeys.servers, (list) => upsertLatestRow(list, server));
};

/**
 * The server row inside a key-set or host-key-confirm answer. The login result and the offered host
 * key belong to the dialog that asked, never to the cached row, so they are left out of it.
 */
export const serverRowOf = ({
  connection: _connection,
  hostKeyOffer: _hostKeyOffer,
  ...server
}: ServerRow & { readonly connection: unknown; readonly hostKeyOffer?: unknown }): ServerRow =>
  server;

export const dropServer = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<ServerRow>>(hostKeys.servers, (list) => removeRow(list, id));
};

export const swapSshSettings = (client: QueryClient, settings: SshSettingsView): void => {
  client.setQueryData<SshSettingsView>(hostKeys.settings, settings);
};

/**
 * An agent's grant as a write answered or the hub pushed it. A live row fills the slot of its kind;
 * a revoked row empties it only when it is the row the slot holds (a replaced grant's ended row can
 * arrive after the new one, and must not empty it).
 */
export const swapSshAccess = (client: QueryClient, access: SshAccess): void => {
  client.setQueryData<SshAccessLive>(hostKeys.access(access.agentId), (held) => {
    const slot = held?.[access.kind] ?? null;
    let next: SshAccess | null = access;
    if (access.revokedAt !== null) {
      next = slot !== null && slot.id !== access.id ? slot : null;
    }
    return {
      base: access.kind === 'base' ? next : (held?.base ?? null),
      layer: access.kind === 'layer' ? next : (held?.layer ?? null),
    };
  });
};

const summaryOf = ({ output: _output, ...summary }: HostCommandView): HostCommandSummary => summary;

type CommandPages = InfiniteData<HostCommandPage, number | null>;

const swapInCommandPages = (
  client: QueryClient,
  show: HostCommandShow,
  summary: HostCommandSummary,
): void => {
  client.setQueryData<CommandPages>(hostKeys.commandsShown(show), (held) => {
    if (held === undefined) {
      return undefined;
    }
    const known = held.pages.some((page) => page.commands.some((row) => row.id === summary.id));
    if (known) {
      return {
        ...held,
        pages: held.pages.map((page) => ({
          ...page,
          commands: page.commands.map((row) => (row.id === summary.id ? summary : row)),
        })),
      };
    }
    const [first, ...rest] = held.pages;
    const loadedIds = held.pages.flatMap((page) => page.commands.map((row) => row.id));
    if (first === undefined || summary.id < Math.max(...loadedIds, 0)) {
      return held;
    }
    return { ...held, pages: [{ ...first, commands: [summary, ...first.commands] }, ...rest] };
  });
};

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
  // a row is in the variants that show its kind: an access event is not a command
  const shown: ReadonlyArray<HostCommandShow> =
    view.eventKind === null ? ['all', 'commands'] : ['all', 'requests'];
  for (const show of shown) {
    swapInCommandPages(client, show, summary);
  }
};

/**
 * A piece of a running command's output the hub pushed, appended to the running row held for it. A
 * piece lands only when its offset is exactly the length of the output held; any other (a piece
 * missed, or the row read over GET after the piece was cut) reads the row again, so the text shown
 * is never a patchwork. A row not held, or no longer running, is left: the GET that opens it, or the
 * finished row, has the text.
 */
export const appendCommandOutput = (client: QueryClient, chunk: HostCommandOutputChunk): void => {
  const held = client.getQueryData<HostCommandView>(hostKeys.command(chunk.id));
  if (held === undefined || held.status !== 'running') {
    return;
  }
  const output = held.output ?? '';
  if (chunk.offset !== output.length) {
    inBackground(client.invalidateQueries({ queryKey: hostKeys.command(chunk.id) }));
    return;
  }
  client.setQueryData<HostCommandView>(hostKeys.command(chunk.id), {
    ...held,
    output: output + chunk.text,
  });
};
