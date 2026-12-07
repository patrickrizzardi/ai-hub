import { useState } from 'react';

import type { McpOAuthStart, McpServerView } from '@shared/validation/McpServer';
import { inBackground } from '@/lib/background';

import type { ApiError } from '../../library/api/http';
import {
  useCreateMcpServer,
  useMcpServers,
  useRemoveClientSecret,
  useStartOauth,
  useUpdateMcpServer,
} from '../api/queries';
import type { McpDraft } from './mcpDraft';
import { createBodyOf, patchBodyOf, removesSecret, startBodyOf } from './mcpDraft';
import { openBlankTab, openSignInTab, sendTabTo } from './openSignIn';
import type { ConnectFlow } from './useConnectFlow';
import { useConnectFlow } from './useConnectFlow';

/** Decides, at the click, whether the draft may go (it shows its own errors); true holds it back. */
export type Gate = (connecting: boolean) => boolean;

export interface McpSession {
  /** The server as the list holds it now; null until a new one is saved. */
  readonly server: McpServerView | null;
  readonly flow: ConnectFlow;
  /** Whether a save, a secret removal or a start is on its way. */
  readonly saving: boolean;
  readonly startPending: boolean;
  /** The hub's refusals, one per request the session makes. */
  readonly errors: {
    readonly save: ApiError | null;
    readonly secret: ApiError | null;
    readonly start: ApiError | null;
  };
  readonly savable: boolean;
  /** Forgets the save's refusal: it was about a place the owner has since left. */
  readonly forgetSaveRefusal: () => void;
  /** Save and close. */
  readonly save: (gate: Gate, onSaved: () => void) => void;
  /** Save, then open the provider's sign-in in a new tab. */
  readonly connect: (gate: Gate) => void;
  /** Opens the sign-in again from the address of the Connect this dialog started. */
  readonly reopen: (gate: Gate) => void;
}

/**
 * What the dialog does with the hub: save the draft (a create, or a patch of what changed), remove
 * the client secret, and start a Connect. A server created here is edited from then on, as the list
 * holds it. Every refusal stays on its mutation for the dialog to show under its field.
 */
export const useMcpSession = ({
  opened,
  draft,
  sendAddresses,
  watching,
}: {
  readonly opened: McpServerView | null;
  readonly draft: McpDraft;
  readonly sendAddresses: boolean;
  /** Whether the OAuth choice is on, so the hub is asked whether a Connect is open. */
  readonly watching: boolean;
}): McpSession => {
  const create = useCreateMcpServer();
  const update = useUpdateMcpServer();
  const removeSecret = useRemoveClientSecret();
  const startOauth = useStartOauth();
  const servers = useMcpServers();
  const [createdId, setCreatedId] = useState<number | null>(null);
  const live = servers.data?.find((row) => row.id === createdId) ?? null;
  const server = opened ?? live;
  const flow = useConnectFlow(server, watching);
  const createBody = createBodyOf(draft, sendAddresses);
  const patchBody = server === null ? null : patchBodyOf(server, draft, sendAddresses);

  /** Saves what changed; the server as saved, or null when the hub refused or there is nothing to save. */
  const saveDraft = async (): Promise<McpServerView | null> => {
    try {
      let saved = server;
      if (server === null) {
        if (createBody === null) {
          return null;
        }
        saved = await create.mutateAsync(createBody);
        setCreatedId(saved.id);
      } else if (patchBody !== null) {
        saved = await update.mutateAsync({ id: server.id, body: patchBody });
      }
      if (saved !== null && removesSecret(server, draft)) {
        await removeSecret.mutateAsync(saved.id);
      }
      return saved;
    } catch {
      // the refusal is on the mutation, shown under its field or in the foot
      return null;
    }
  };

  const startConnect = async (serverId: number, body: McpOAuthStart): Promise<string | null> => {
    try {
      return (await startOauth.mutateAsync({ id: serverId, body })).authorizeUrl;
    } catch {
      return null;
    }
  };

  const busy =
    create.isPending || update.isPending || removeSecret.isPending || startOauth.isPending;
  const connect: McpSession['connect'] = (gate) => {
    if (busy || draft.name.trim() === '' || draft.url.trim() === '' || gate(true)) {
      return;
    }
    // opened first, in the click: a tab opened after the requests is blocked (openSignIn.ts)
    const tab = openBlankTab();
    inBackground(
      (async (): Promise<void> => {
        const saved = await saveDraft();
        const address = saved === null ? null : await startConnect(saved.id, startBodyOf(draft));
        if (saved === null || address === null) {
          tab?.close();
          return;
        }
        sendTabTo(tab, address);
        flow.begin(saved.oauthConnectResult?.at ?? null, address);
      })(),
    );
  };

  return {
    server,
    flow,
    saving: busy,
    startPending: startOauth.isPending,
    errors: {
      save: server === null ? create.error : update.error,
      secret: removeSecret.error,
      start: startOauth.error,
    },
    forgetSaveRefusal: () => {
      create.reset();
      update.reset();
    },
    savable:
      server === null ? createBody !== null : patchBody !== null || removesSecret(server, draft),
    save: (gate, onSaved) => {
      if (busy || gate(false)) {
        return;
      }
      inBackground(
        saveDraft().then((saved) => {
          if (saved !== null) {
            onSaved();
          }
        }),
      );
    },
    connect,
    reopen: (gate) => {
      // from the address already in hand, in the click; with none (a Connect begun in another tab), start again
      if (flow.authorizeUrl === null || !openSignInTab(flow.authorizeUrl)) {
        connect(gate);
      }
    },
  };
};
