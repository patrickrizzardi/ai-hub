import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import type { McpServerView } from '@shared/validation/McpServer';

import {
  footAlert,
  footMessage,
  issueFor,
  joinNotices,
  useDeleteFlow,
} from '../../secrets/components/dialogParts';
import { useCreateMcpServer, useDeleteMcpServer, useUpdateMcpServer } from '../api/queries';
import { createBodyOf, oauthIncomplete, patchBodyOf } from '../logic/mcpDraft';
import { useMcpDraft } from '../logic/useMcpDraft';
import { AuthField, OauthFields } from './McpOauthFields';
import { AddressField, KeyFields, NameField } from './McpServerFields';

const dialogFields = ['name', 'url', 'apiKey', 'oauth'];

const submitLabel = (adding: boolean, saving: boolean): string => {
  if (saving) {
    return 'Saving…';
  }
  return adding ? 'Add server' : 'Save server';
};

/**
 * Add a remote MCP server, or edit one and delete it. The draft is local to the dialog and nothing
 * is sent until Add or Save. The key, client secret and refresh token are write-only (KeyFields, OauthFields). A save sends only the fields that
 * changed, and the hub's refusal lands under the field it names. Delete asks twice.
 */
export const McpServerDialog = ({
  server,
  onClose,
}: {
  /** The server to edit; null adds one. */
  readonly server: McpServerView | null;
  readonly onClose: () => void;
}): ReactElement => {
  const create = useCreateMcpServer();
  const update = useUpdateMcpServer();
  const remove = useDeleteMcpServer();
  const { draft, ...set } = useMcpDraft(server);
  const adding = server === null;
  const createBody = createBodyOf(draft);
  const patchBody = server === null ? null : patchBodyOf(server, draft);
  const ready = server === null ? createBody !== null : patchBody !== null;
  const saving = create.isPending || update.isPending;
  const error = adding ? create.error : update.error;
  const deletion = useDeleteFlow({
    thing: server?.name ?? 'this server',
    pending: remove.isPending,
    locked: saving,
    error: remove.error,
    onDelete: () => {
      if (server !== null) {
        remove.mutate(server.id, { onSuccess: onClose });
      }
    },
  });
  const save = (): void => {
    if (saving || remove.isPending) {
      return;
    }
    if (server === null) {
      if (createBody !== null) {
        create.mutate(createBody, { onSuccess: onClose });
      }
    } else if (patchBody !== null) {
      update.mutate({ id: server.id, body: patchBody }, { onSuccess: onClose });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={adding ? 'Add MCP server' : `Edit ${server.name}`}
      description={
        adding
          ? 'A hosted MCP server whose tools agents can use. The hub connects to it for the agent, so agents never hold the key.'
          : 'Change its address or sign-in, or delete it. A new address or sign-in clears its last Test.'
      }
      busy={saving || remove.isPending}
      focusFirstField
      footer={
        <>
          {adding ? null : deletion.button}
          <Button variant="ghost" disabled={saving || remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} aria-disabled={saving} onClick={save}>
            {submitLabel(adding, saving)}
          </Button>
        </>
      }
      notice={joinNotices(
        adding ? null : deletion.notice,
        footAlert(footMessage(error, dialogFields)),
        footAlert(footMessage(remove.error)),
      )}
    >
      <NameField value={draft.name} onChange={set.setName} error={issueFor(error, 'name')} />
      <AddressField value={draft.url} onChange={set.setUrl} error={issueFor(error, 'url')} />
      <AuthField value={draft.auth} onChange={set.setAuth} />
      {draft.auth === 'key' ? (
        <KeyFields
          server={server}
          value={draft.newKey}
          onChange={set.setNewKey}
          choice={draft.keyChoice}
          onChoice={set.setKeyChoice}
          error={issueFor(error, 'apiKey')}
        />
      ) : null}
      {draft.auth === 'oauth' ? (
        <OauthFields
          server={server}
          value={draft.oauth}
          onChange={set.setOauth}
          replacing={draft.oauthReplace}
          onReplacing={set.setOauthReplace}
          incomplete={oauthIncomplete(server, draft)}
        />
      ) : null}
    </Dialog>
  );
};
