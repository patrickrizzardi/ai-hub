import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

import type { OrgLine } from '../api/types';
import { Header } from '../SideHeader';
import type { InspectorActions, SeatInfo } from './Inspector';

export const ObserveLinePanel = ({
  line,
  lines,
  seats,
  actions,
}: {
  readonly line: OrgLine;
  readonly lines: ReadonlyArray<OrgLine>;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => {
  const name = (id: number): string => seats.get(id)?.name ?? `seat ${id}`;
  const [from, to] = [name(line.fromSeatId), name(line.toSeatId)];
  const alsoWatches = lines.filter(
    (row) => row.kind === 'observe' && row.fromSeatId === line.fromSeatId && row.id !== line.id,
  );
  return (
    <>
      <Header
        title="Observe line"
        chips={
          <Badge tone="neutral" className="text-line-observe!">
            teal, dotted
          </Badge>
        }
        meta={`${from} watches ${to}`}
      >
        {`${from} reads what ${to} says in its sessions, thinking included, and what is said to it. It can send suggestions into those sessions, and nothing else.`}
      </Header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid gap-[7px] border-b border-line px-3.5 py-[11px]">
          <div className="text-label font-medium text-dim">Observer</div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <Badge>{from}</Badge>
            <span className="text-dim">watches</span>
            <Badge>{to}</Badge>
          </div>
          <small className="text-small leading-[1.45] text-faint">
            The diamond sits on the watched agent. Observe lines are exempt from the loop, upward
            and level rules, like consult lines.
          </small>
        </div>
        {alsoWatches.length === 0 ? null : (
          <div className="grid gap-[7px] border-b border-line px-3.5 py-[11px]">
            <div className="text-label font-medium text-dim">{`${from} also watches`}</div>
            <div className="flex flex-wrap gap-1.5">
              {alsoWatches.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => actions.selectLine(row.id)}
                  className="cursor-pointer border-0 bg-transparent p-0"
                >
                  <Badge>{name(row.toSeatId)}</Badge>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 px-3.5 py-[11px]">
          <Button
            variant="danger"
            size="sm"
            onClick={() => actions.askRemoveLine({ kind: 'line', id: line.id })}
          >
            Delete line
          </Button>
          <span className="text-small text-dim">or press Delete</span>
        </div>
      </div>
    </>
  );
};
