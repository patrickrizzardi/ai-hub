import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { describeFailure } from '@/lib/failure';

import { useRevokeSshLayer } from '../api/requests';
import type { SshAccess } from '../api/types';
import { accessWords, layerReturns } from '../logic/accessRequest';
import { ReturnsLine } from './GrantSwap';

const clockTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * Temporary access (4d): the agent's approved request, a layer over its base. A read-only line with
 * Revoke only: the badge, when it was approved, its clock (passed in, drawn as the base's is) and
 * what it returns to. Revoke ends it at once and the agent is back on its base; the tick and timer
 * above and below edit the base underneath, never this.
 */
export const LayerLine = ({
  layer,
  base,
  clockView,
  now,
}: {
  readonly layer: SshAccess;
  readonly base: SshAccess | null;
  /** The layer's time left, drawn by the group's clock. */
  readonly clockView: ReactElement;
  readonly now: number;
}): ReactElement => {
  const revoke = useRevokeSshLayer(layer.agentId);
  return (
    <div className="grid gap-2 rounded-control bg-surface px-3 py-2.5 ring-1 ring-acc-hair ring-inset">
      <div className="flex flex-wrap items-center gap-2.5">
        <Badge tone="accent" size="sm">
          temporary
        </Badge>
        <span className="text-small text-dim">approved {clockTime(layer.createdAt)}</span>
        <span className="rounded-control bg-acc-wash px-2.5 py-[7px] text-label leading-none font-medium text-fg ring-1 ring-acc-hair ring-inset">
          {accessWords(layer.level)} in effect
        </span>
        <span className="flex-1" />
        <Button
          variant="secondary"
          size="sm"
          disabled={revoke.isPending}
          className="max-sm:min-h-11"
          onClick={() => revoke.mutate(undefined)}
        >
          {revoke.isPending ? 'Revoking…' : 'Revoke'}
        </Button>
      </div>
      {clockView}
      <ReturnsLine returns={layerReturns(layer, base, now)} now={now} />
      {revoke.isError ? (
        <span role="alert" className="text-small text-crit">
          ✕ Not revoked: the hub answered “{describeFailure(revoke.error).message}”.
        </span>
      ) : null}
    </div>
  );
};
