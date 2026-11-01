import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Tooltip } from '@/components/ui/Tooltip';

import { ownerLabel } from '../logic/chart';
import { Header } from '../SideHeader';
import type { InspectorActions, SeatInfo } from './Inspector';

/*
 * The side column when no single seat or line is selected: a group of seats, or the chart as a
 * whole (Inspector.tsx picks which).
 */

/* Two or more seats: who they are, how to move them together, and a way to remove them all. */
export const GroupPanel = ({
  ids,
  owner,
  ownerName,
  seats,
  actions,
}: {
  readonly ids: ReadonlyArray<number>;
  readonly owner: boolean;
  readonly ownerName: string;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => {
  const names = [
    ...(owner ? [ownerLabel(ownerName)] : []),
    ...ids.map((id) => seats.get(id)?.name ?? `seat ${id}`),
  ];
  const shown = names.slice(0, 6).join(', ');
  const more = names.length > 6 ? ` and ${names.length - 6} more` : '';
  return (
    <>
      <Header title={`${names.length} seats selected`}>
        {`${shown}${more}.`}
        <span className="mt-1.5 block">
          Drag any selected seat to move them all. Shift+click adds or removes a seat.
        </span>
      </Header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="px-3.5 py-[11px]">
          <Tooltip content="Removes the selected seats and their lines. Their delegates become unattached. You are never removed.">
            <Button variant="danger" size="sm" onClick={() => actions.askRemoveSeats(ids)}>
              {`Remove ${ids.length} ${ids.length === 1 ? 'seat' : 'seats'}`}
            </Button>
          </Tooltip>
        </div>
      </div>
    </>
  );
};

export const ChartPanel = ({
  seatCount,
  consultCount,
  unattached,
}: {
  readonly seatCount: number;
  readonly consultCount: number;
  readonly unattached: number;
}): ReactElement => (
  <>
    <Header title="Chart">
      {`${seatCount} ${seatCount === 1 ? 'seat' : 'seats'}, ${consultCount} consult ${consultCount === 1 ? 'line' : 'lines'}${unattached > 0 ? `, ${unattached} ${unattached === 1 ? 'seat' : 'seats'} unattached` : ''}.`}
    </Header>
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="grid gap-2.5 px-3.5 py-3.5 text-label leading-normal text-dim">
        <p className="m-0">Select a seat or a line to edit it here.</p>
        <p className="m-0">
          Drag a seat to move it. Drag from its{' '}
          <b className="font-medium text-line-delegate">bottom handle</b> onto another seat to
          delegate work to it, or from a{' '}
          <b className="font-medium text-line-consult">side handle</b> to consult it.
        </p>
      </div>
      <div className="px-3.5 pb-3.5">
        <InlineNotice boxed tone="info">
          A chart edit reaches only sessions started afterwards. Sessions already running keep the
          text they started with.
        </InlineNotice>
      </div>
    </div>
  </>
);
