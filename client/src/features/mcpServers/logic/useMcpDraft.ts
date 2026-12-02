import { useRef, useState } from 'react';

import type { McpOAuthSettings } from '@shared/validation/McpServer';

import type { McpServerRow } from '../api/types';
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

const startingAuth = (server: McpServerRow | null): AuthChoice => {
  if (server === null) {
    return 'key';
  }
  return opensOnOauth(server) ? 'oauth' : server.auth;
};

const draftOf = (server: McpServerRow | null, nextRowId: () => number): McpDraft => {
  const settings = server?.oauthSettings ?? null;
  return {
    name: server?.name ?? '',
    url: server?.url ?? '',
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
export const useMcpDraft = (server: McpServerRow | null): McpDraftState => {
  const rowCounter = useRef(0);
  const nextRowId = (): number => {
    rowCounter.current += 1;
    return rowCounter.current;
  };
  const [draft, setDraft] = useState<McpDraft>(() => draftOf(server, nextRowId));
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
