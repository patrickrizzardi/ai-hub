import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';

import type { Connection } from '../logic/connectionState';

/** The primary button's words once OAuth is chosen: what Save and connect says in each state. */
const connectWords = (connection: Connection, adding: boolean, connecting: boolean): string => {
  if (connecting) {
    return 'Connecting…';
  }
  if (connection.kind === 'expired') {
    return 'Save and connect again';
  }
  if (connection.kind === 'failed') {
    return 'Save and try again';
  }
  return adding ? 'Add and connect' : 'Save and connect';
};

/**
 * The dialog's action row. With OAuth chosen and no sign-in held (or one that expired or failed),
 * Save and connect is the one filled button and Save server stays beside it for "save now, sign in
 * later"; once connected, Save server is the filled one. While a Connect is open both are
 * aria-disabled, so the reason sits beside them in the Connection row.
 */
export const McpDialogFooter = ({
  deleteButton,
  adding,
  oauthOn,
  connection,
  connecting,
  saving,
  savable,
  canConnect,
  onClose,
  onSave,
  onConnect,
}: {
  /** Delete, for a saved server. */
  readonly deleteButton: ReactNode;
  readonly adding: boolean;
  readonly oauthOn: boolean;
  readonly connection: Connection;
  readonly connecting: boolean;
  readonly saving: boolean;
  readonly savable: boolean;
  /** A name and an address are filled: Connect needs nothing else the hub does not check. */
  readonly canConnect: boolean;
  readonly onClose: () => void;
  readonly onSave: () => void;
  readonly onConnect: () => void;
}): ReactElement => {
  const saveWords = adding ? 'Add server' : 'Save server';
  const savedWords = saving && !connecting ? 'Saving…' : saveWords;
  const connectAgain =
    oauthOn && connection.kind !== 'connected' && connection.kind !== 'disconnecting';
  return (
    <>
      {deleteButton}
      <Button variant="ghost" disabled={saving} onClick={onClose}>
        Cancel
      </Button>
      {connectAgain ? (
        <>
          <Button
            variant="secondary"
            disabled={!savable && !connecting}
            aria-disabled={saving || connecting}
            onClick={connecting ? undefined : onSave}
          >
            {savedWords}
          </Button>
          <Button
            disabled={!canConnect}
            aria-disabled={saving || connecting}
            onClick={connecting ? undefined : onConnect}
          >
            {connectWords(connection, adding, connecting)}
          </Button>
        </>
      ) : (
        <Button disabled={!savable} aria-disabled={saving} onClick={onSave}>
          {savedWords}
        </Button>
      )}
    </>
  );
};
