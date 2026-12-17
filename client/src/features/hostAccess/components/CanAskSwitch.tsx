import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { usePendingChanges } from '../../inbox/api/queries';
import { useRestoreRequest, useSetSshRequestSetting, useSshRequestSetting } from '../api/requests';

const linkLook = 'text-acc underline decoration-acc-dash underline-offset-2';

/** Chief's words for the greyed-out switch, whatever the cause; the line under it names the fix. */
const unavailableTip = 'Agent needs SSH access checked on';

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * "Can ask for SSH access" (4d): one switch per agent at the top of the Server access group, on by
 * default, applying at once. Off, the agent cannot ask; it keeps what the user grants. Turning it off
 * withdraws the agent's waiting requests, and an Undo turns it on again and restores them. It is
 * greyed out (aria-disabled, still focusable, with a tooltip) while the user's SSH switch is off or
 * they have no server; the line under it says which, with the link that fixes it. It keeps its value
 * underneath and applies again once the cause is fixed.
 */
export const CanAskSwitch = ({
  agentId,
  agentName,
}: {
  readonly agentId: number;
  readonly agentName: string;
}): ReactElement | null => {
  const setting = useSshRequestSetting(agentId);
  const change = useSetSshRequestSetting(agentId);
  const restore = useRestoreRequest();
  const changes = usePendingChanges();
  // the requests the last switch-off withdrew, kept for its Undo
  const [withdrawn, setWithdrawn] = useState<ReadonlyArray<number>>([]);
  if (setting.data === undefined) {
    return null;
  }
  const { canAsk, optedOutAt, unavailable } = setting.data;
  const waiting =
    changes.data?.filter(
      (entry) =>
        entry.kind === 'sshAccess' &&
        entry.status === 'pending' &&
        entry.proposerAgentId === agentId,
    ).length ?? 0;
  const unavailableLine = {
    sshSwitchOff: (
      <>
        Not available while your SSH switch is off.{' '}
        <Link to="/settings/toolchains#ssh" className={linkLook}>
          Turn on SSH in Settings › Toolchains
        </Link>
      </>
    ),
    noServers: (
      <>
        Not available until you add a server.{' '}
        <Link to="/settings/toolchains#ssh" className={linkLook}>
          Add a server in Settings › Toolchains › SSH
        </Link>
      </>
    ),
  };
  const describe = (): ReactElement | string => {
    if (unavailable !== null) {
      return unavailableLine[unavailable];
    }
    return canAsk
      ? `${agentName} can ask you for SSH access, for a time, with a reason. Nothing is granted until you approve. Requests come to your chat or Inbox.`
      : `${agentName} can’t ask for SSH access. It keeps what you grant below.`;
  };
  const figure = (): ReactElement | string | null => {
    if (!canAsk) {
      return optedOutAt === null ? 'off' : `off since ${clock(optedOutAt)}`;
    }
    return waiting === 0 ? null : (
      <>
        {waiting} waiting ·{' '}
        <Link to="/inbox" className={linkLook}>
          Open
        </Link>
      </>
    );
  };
  const row = (
    <Switch
      checked={canAsk}
      waiting={unavailable !== null || change.isPending}
      onCheckedChange={(next) => {
        restore.reset();
        change.mutate(next, { onSuccess: (done) => setWithdrawn(done.withdrawnRequestIds) });
      }}
      label="Can ask for SSH access"
      description={describe()}
      figure={figure()}
    />
  );
  const undo = (): void => {
    const ids = withdrawn;
    setWithdrawn([]);
    inBackground(
      change.mutateAsync(true).then(async () => {
        await Promise.all(ids.map(async (id) => restore.mutateAsync(id)));
      }),
    );
  };
  return (
    <div className="grid gap-1">
      {unavailable === null ? (
        row
      ) : (
        <Tooltip content={unavailableTip} align="start">
          <span className="block">{row}</span>
        </Tooltip>
      )}
      {withdrawn.length === 0 ? null : (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 px-2.5 text-small text-prose"
        >
          <span>
            <b className="font-medium text-fg">{agentName} can’t ask for SSH access.</b>{' '}
            {withdrawn.length === 1
              ? 'Its waiting request was'
              : `Its ${withdrawn.length} waiting requests were`}{' '}
            withdrawn.
          </span>
          <Button variant="secondary" size="sm" onClick={undo}>
            Undo
          </Button>
        </div>
      )}
      {change.isError ? (
        <span role="alert" className="px-2.5 text-small text-crit">
          ✕ Not changed: {describeFailure(change.error).message}
        </span>
      ) : null}
    </div>
  );
};
