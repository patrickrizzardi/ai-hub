import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { plural } from '../../secrets/logic/format';
import { useSetSshEnabled } from '../api/queries';
import { useRestoreRequest } from '../api/requests';

/**
 * The SSH switch of the card (1a, 1b): on or off at once, its refusal worded under it. Turning it
 * off withdraws the agents' waiting access requests; an Undo turns it on again and restores them.
 */
export const SshSwitchRow = ({
  enabled,
  serverCount,
}: {
  readonly enabled: boolean;
  readonly serverCount: number;
}): ReactElement => {
  const setEnabled = useSetSshEnabled();
  const restore = useRestoreRequest();
  // the requests the last switch-off withdrew, kept for its Undo
  const [withdrawn, setWithdrawn] = useState<ReadonlyArray<number>>([]);
  return (
    <div className="px-1.5 pt-1.5 pb-1">
      <Switch
        checked={enabled}
        waiting={setEnabled.isPending}
        onCheckedChange={(next) => {
          restore.reset();
          setEnabled.mutate(next, {
            onSuccess: (done) => setWithdrawn(done.withdrawnRequestIds),
          });
        }}
        label={
          <span className="flex flex-wrap items-center gap-2">
            SSH to your servers
            <Badge tone="outline" size="sm" className="border border-dashed">
              yours only
            </Badge>
          </span>
        }
        description={
          enabled
            ? 'Lets agents reach servers you add here, over SSH, as the user you name. You give each agent access, for a set time, on its Tools tab.'
            : 'Off. No agent can reach your servers. Your servers, their keys and every agent’s access are kept and apply again when you turn it on.'
        }
        figure={plural(serverCount, 'server')}
      />
      {withdrawn.length === 0 ? null : (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 px-2.5 pb-2 text-small text-prose"
        >
          <span>
            <b className="font-medium text-fg">SSH is off.</b>{' '}
            {withdrawn.length === 1
              ? 'The agent request that was waiting was'
              : `The ${withdrawn.length} agent requests that were waiting were`}{' '}
            withdrawn.
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const ids = withdrawn;
              setWithdrawn([]);
              inBackground(
                setEnabled.mutateAsync(true).then(async () => {
                  await Promise.all(ids.map(async (id) => restore.mutateAsync(id)));
                }),
              );
            }}
          >
            Undo
          </Button>
        </div>
      )}
      {setEnabled.isError ? (
        <p role="alert" className="m-0 px-2.5 pb-2 text-small text-crit">
          ✕ Couldn’t turn SSH {enabled ? 'off' : 'on'}: the hub answered “
          {describeFailure(setEnabled.error).message}”. Try again.
        </p>
      ) : null}
    </div>
  );
};
