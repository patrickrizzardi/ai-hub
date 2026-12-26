import { useRef, useState } from 'react';

import type { McpOAuthSettings, McpServerView } from '@shared/validation/McpServer';

import type { AuthChoice, ExtraParamRow, KeyChoice, McpDraft } from './mcpDraft';
import { opensOnOauth } from './mcpDraft';

export interface McpDraftState {
  readonly draft: McpDraft;
  readonly set: (change: Partial<McpDraft>) => void;
  readonly setAuth: (auth: AuthChoice) => void;
  readonly setKeyChoice: (keyChoice: KeyChoice) => void;
  readonly addParam: () => void;
  readonly setParam: (
    rowId: number,
    change: Partial<Pick<ExtraParamRow, 'name' | 'value'>>,
  ) => void;
  readonly removeParam: (rowId: number) => void;
}

const paramRowsOf = (
  settings: McpOAuthSettings | null,
  nextRowId: () => number,
): Array<ExtraParamRow> =>
  Object.entries(settings?.extraParams ?? {}).map(([name, value]) => ({
    rowId: nextRowId(),
    name,
    value,
  }));

const startingAuth = (server: McpServerView | null): AuthChoice => {
  if (server === null) {
    return 'key';
  }
  return opensOnOauth(server) ? 'oauth' : server.auth;
};

/** Where the server runs, as the draft holds it: a hosted one's address, or the place on an SSH server. */
const placeOf = (
  server: McpServerView | null,
): Pick<McpDraft, 'place' | 'url' | 'sshServerId' | 'sshPort' | 'sshPath'> => {
  const ssh = server?.ssh ?? null;
  if (ssh === null) {
    return {
      place: 'hosted',
      url: server?.url ?? '',
      sshServerId: '',
      sshPort: '',
      sshPath: '/mcp',
    };
  }
  // the url of a tunnelled server is derived from its place, never typed
  return {
    place: 'ssh',
    url: '',
    sshServerId: String(ssh.serverId),
    sshPort: String(ssh.port),
    sshPath: ssh.path,
  };
};

const draftOf = (
  server: McpServerView | null,
  initialName: string | undefined,
  nextRowId: () => number,
): McpDraft => {
  const settings = server?.oauthSettings ?? null;
  return {
    name: server?.name ?? initialName ?? '',
    ...placeOf(server),
    auth: startingAuth(server),
    newKey: '',
    keyChoice: 'keep',
    clientId: server?.oauthClientId ?? '',
    clientSecret: '',
    secretChoice: 'keep',
    scopes: settings?.scope?.split(' ') ?? [],
    extraParams: paramRowsOf(settings, nextRowId),
    authorizeUrl: settings?.authorizeUrl ?? '',
    tokenUrl: settings?.tokenUrl ?? '',
    tokenPath: settings?.tokenPath ?? '',
    registrationUrl: settings?.registrationUrl ?? '',
    disconnect: false,
  };
};

/**
 * The dialog's local draft, copied from the server when the dialog opens (null for a new server)
 * and edited without touching the cached server data. A new server starts on the API key, which
 * stays optional; a server whose OAuth sign-in is set up or begun starts on OAuth.
 */
export const useMcpDraft = (server: McpServerView | null, initialName?: string): McpDraftState => {
  const rowCounter = useRef(0);
  const nextRowId = (): number => {
    rowCounter.current += 1;
    return rowCounter.current;
  };
  const [draft, setDraft] = useState<McpDraft>(() => draftOf(server, initialName, nextRowId));
  const set = (change: Partial<McpDraft>): void => setDraft((held) => ({ ...held, ...change }));
  return {
    draft,
    set,
    setAuth: (auth) => set({ auth }),
    setKeyChoice: (keyChoice) => set({ keyChoice }),
    addParam: () =>
      setDraft((held) => ({
        ...held,
        extraParams: [...held.extraParams, { rowId: nextRowId(), name: '', value: '' }],
      })),
    setParam: (rowId, change) =>
      setDraft((held) => ({
        ...held,
        extraParams: held.extraParams.map((row) =>
          row.rowId === rowId ? { ...row, ...change } : row,
        ),
      })),
    removeParam: (rowId) =>
      setDraft((held) => ({
        ...held,
        extraParams: held.extraParams.filter((row) => row.rowId !== rowId),
      })),
  };
};
