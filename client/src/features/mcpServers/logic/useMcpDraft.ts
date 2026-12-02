import { useState } from 'react';

import type { McpServerView } from '@shared/validation/McpServer';

import type { AuthChoice, KeyChoice, McpDraft } from './mcpDraft';

export interface McpDraftState {
  readonly draft: McpDraft;
  readonly setName: (name: string) => void;
  readonly setUrl: (url: string) => void;
  readonly setAuth: (auth: AuthChoice) => void;
  readonly setNewKey: (newKey: string) => void;
  readonly setKeyChoice: (keyChoice: KeyChoice) => void;
  readonly setOauth: (oauth: McpDraft['oauth']) => void;
  readonly setOauthReplace: (oauthReplace: boolean) => void;
}

/**
 * The dialog's local draft, copied from the server when the dialog opens (null for a new server)
 * and edited without touching the cached server data. A new server starts on the API key, which
 * stays optional.
 */
export const useMcpDraft = (server: McpServerView | null): McpDraftState => {
  const [name, setName] = useState(server?.name ?? '');
  const [url, setUrl] = useState(server?.url ?? '');
  const [auth, setAuth] = useState<AuthChoice>(server?.auth ?? 'key');
  const [newKey, setNewKey] = useState('');
  const [keyChoice, setKeyChoice] = useState<KeyChoice>('keep');
  const [oauth, setOauth] = useState<McpDraft['oauth']>({
    clientId: server?.oauthClientId ?? '',
    clientSecret: '',
    refreshToken: '',
  });
  const [oauthReplace, setOauthReplace] = useState(false);
  return {
    draft: { name, url, auth, newKey, keyChoice, oauth, oauthReplace },
    setName,
    setUrl,
    setAuth,
    setNewKey,
    setKeyChoice,
    setOauth,
    setOauthReplace,
  };
};
