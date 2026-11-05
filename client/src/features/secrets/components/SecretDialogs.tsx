import type { ReactElement } from 'react';
import { useLayoutEffect, useRef } from 'react';

import { FocusReturnContext } from '@/components/ui/Dialog';

import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import type { Project } from '../../library/api/types';
import { EditAttachment } from '../../services/components/EditAttachment';
import type { SessionsRead } from '../logic/accounts';
import { AccountDialog } from './AccountDialog';
import { GitTokenDialog } from './GitTokenDialog';
import { ImportDialog } from './ImportDialog';
import { AddSecretDialog, EditSecretDialog, ReplaceSecretDialog } from './SecretDialog';

/** Which dialog is open, with what it opened on; null when none is. */
export type OpenDialog =
  | { readonly kind: 'add'; readonly projectId: number | null }
  | { readonly kind: 'edit'; readonly secret: SecretView }
  | { readonly kind: 'replace'; readonly secret: SecretView }
  | { readonly kind: 'import'; readonly projectId: number | null }
  | {
      readonly kind: 'attachment';
      readonly attachmentId: number;
      /** The variable the owner clicked, which the dialog opens on. */
      readonly variableId?: number;
    }
  | { readonly kind: 'git'; readonly token: SecretView | null }
  | { readonly kind: 'account'; readonly account: AccountView | null; readonly openToken: boolean }
  | null;

interface SecretDialogsProps {
  readonly open: OpenDialog;
  readonly onOpen: (dialog: OpenDialog) => void;
  readonly projects: ReadonlyArray<Project>;
  readonly secrets: ReadonlyArray<SecretView>;
  readonly accounts: ReadonlyArray<AccountView>;
  /** The sessions an account dialog names who is running from, or why there are none yet. */
  readonly sessions: SessionsRead;
}

/**
 * The one dialog a secrets list has open. Each mounts only while it is open, so whatever value
 * was typed into it goes with it when it closes. An account dialog reads its account from the
 * cache as it stands, so a save, a Test or a removed token shows in it at once.
 */
export const SecretDialogs = ({
  open,
  onOpen,
  projects,
  secrets,
  accounts,
  sessions,
}: SecretDialogsProps): ReactElement | null => {
  const close = (): void => onOpen(null);
  // what held focus as the first dialog opened, for the dialogs that replace it (Add, then Import)
  // to return to: at that moment, in the commit that mounts it, the opener still has focus
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (open !== null && !wasOpen.current && active instanceof HTMLElement) {
      opener.current = active === document.body ? null : active;
    }
    wasOpen.current = open !== null;
  }, [open]);
  return (
    <FocusReturnContext.Provider value={opener}>
      {dialogFor(open, onOpen, close, {
        projects,
        secrets,
        accounts,
        sessions,
      })}
    </FocusReturnContext.Provider>
  );
};

const dialogFor = (
  open: OpenDialog,
  onOpen: (dialog: OpenDialog) => void,
  close: () => void,
  { projects, secrets, accounts, sessions }: Omit<SecretDialogsProps, 'open' | 'onOpen'>,
): ReactElement | null => {
  switch (open?.kind) {
    case 'add':
      return (
        <AddSecretDialog
          projects={projects}
          projectId={open.projectId}
          secrets={secrets}
          onClose={close}
          onImport={(projectId) => onOpen({ kind: 'import', projectId })}
        />
      );
    case 'edit':
      return <EditSecretDialog secret={open.secret} projects={projects} onClose={close} />;
    case 'replace':
      return <ReplaceSecretDialog secret={open.secret} projects={projects} onClose={close} />;
    case 'import':
      return (
        <ImportDialog
          projects={projects}
          projectId={open.projectId}
          secrets={secrets}
          onClose={close}
        />
      );
    case 'attachment':
      return (
        <EditAttachment
          attachmentId={open.attachmentId}
          {...(open.variableId === undefined ? {} : { variableId: open.variableId })}
          onClose={close}
        />
      );
    case 'git':
      return <GitTokenDialog token={open.token} onClose={close} />;
    case 'account': {
      const fresh =
        open.account === null
          ? null
          : (accounts.find((account) => account.id === open.account?.id) ?? open.account);
      return (
        <AccountDialog
          account={fresh}
          accounts={accounts}
          projects={projects}
          sessions={sessions}
          openToken={open.openToken}
          onClose={close}
        />
      );
    }
    case undefined:
    default:
      return null;
  }
};
