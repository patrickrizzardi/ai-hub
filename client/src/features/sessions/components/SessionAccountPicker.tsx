import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import type { MenuItem } from '@/components/ui/Menu';
import { Menu } from '@/components/ui/Menu';
import { describeFailure } from '@/lib/failure';
import type { AccountView } from '@shared/validation/Account';

import { useAccounts } from '../../secrets/api/queries';
import { sourceWords, tokenProblem } from '../../secrets/logic/accounts';
import { usePinSessionAccount } from '../api/queries';
import type { SessionView } from '../api/types';

/** What an account's row in the picker says on its right. */
const accountDetail = (account: AccountView): ReactElement => (
  <span className="text-dim">
    {tokenProblem(account) === 'noToken' ? 'no token: its next turn fails' : null}
    {tokenProblem(account) === 'refused' ? 'token refused: its next turn may fail' : null}
    {tokenProblem(account) === null && account.isDefault ? 'default' : null}
  </span>
);

/**
 * The account the session's next turn runs on, and where that comes from (pinned, the session
 * above it, its project, the default), as a chip in its header that opens the picker: each account
 * pins the session to it, and Follow project takes the pin off. A switch applies from the next
 * turn, and the picker says so. An account with no token can be picked, but its next turn fails, so
 * the picker marks it and the chip's line says so while the session is on it. A refused or failed
 * pin shows its words under the chip until dismissed or another pin is tried.
 */
export const SessionAccountPicker = ({
  session,
}: {
  readonly session: SessionView;
}): ReactElement => {
  const accounts = useAccounts();
  const pin = usePinSessionAccount();
  const name = session.accountName ?? 'No account';
  const source = sourceWords[session.accountSource];
  const running = (accounts.data ?? []).find((account) => account.id === session.accountId);
  const items: Array<MenuItem> = [
    {
      label: 'Follow project',
      detail: (
        <span className="text-dim">
          {session.parentSessionId === null ? 'its project, else the default' : 'the session above'}
        </span>
      ),
      checked: session.pinnedAccountId === null,
      onSelect: () => pin.mutate({ sessionId: session.id, accountId: null }),
    },
    ...(accounts.data ?? []).map((account) => ({
      label: account.name,
      detail: accountDetail(account),
      checked: session.pinnedAccountId === account.id,
      onSelect: () => pin.mutate({ sessionId: session.id, accountId: account.id }),
    })),
  ];
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Menu
        aria-label="Run this session on"
        items={items}
        hint={
          <span className="text-dim">
            Applies from the next turn; a turn running now keeps its account.
          </span>
        }
        trigger={
          <button
            type="button"
            aria-label={
              pin.isPending
                ? `Account: switching from ${name}. Change it`
                : `Account: ${name}, ${source}. Change it`
            }
            className="inline-flex items-center gap-1.5 rounded-chip border-0 bg-surface-2 px-[9px] py-[5px] text-small leading-none font-medium text-dim hover:bg-hover hover:text-fg"
          >
            <Icon name="key" size={12} />
            <span className="text-fg">{pin.isPending ? 'Switching…' : name}</span>
            <span>· {source}</span>
            <Icon name="chevron" size={12} className="rotate-90" />
          </button>
        }
      />
      {running !== undefined && tokenProblem(running) !== null ? (
        <span
          role="status"
          className="flex items-center gap-1.5 text-small leading-[1.4] text-warn"
        >
          <Icon name="warn" size={12} />
          {tokenProblem(running) === 'noToken'
            ? `${running.name} has no token, so this session’s next turn fails.`
            : `${running.name}’s last Test was refused, so this session’s next turn may fail.`}
          <Link to="/settings/secrets" className="text-acc no-underline hover:text-acc-2">
            Add one in Settings
          </Link>
        </span>
      ) : null}
      {pin.error === null ? null : (
        <span role="alert" className="flex items-center gap-1.5 text-small leading-[1.4] text-crit">
          Could not switch the account: {describeFailure(pin.error).message}
          <button
            type="button"
            onClick={() => pin.reset()}
            className="cursor-pointer border-0 bg-transparent p-0 text-small text-dim hover:text-fg"
          >
            Dismiss
          </button>
        </span>
      )}
    </span>
  );
};
