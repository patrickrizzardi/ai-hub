import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import type { CanvasApi, View } from '@/components/canvas/Canvas';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Menu } from '@/components/ui/Menu';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { useAgents } from '@/features/library/api/queries';
import type { Agent } from '@/features/library/api/types';
import { DeleteDialog } from '@/features/library/components/DeleteDialog';
import { inBackground } from '@/lib/background';

import { useOrg } from '../api/queries';
import type { OrgChart } from '../api/types';
import type { OrgView } from '../OrgHeader';
import { OrgHeader } from '../OrgHeader';
import { chartDepth } from '../logic/chart';
import { ChartCanvas } from './ChartCanvas';
import { Inspector } from './Inspector';
import { useDesignEditor } from './useDesignEditor';
import type { DesignEditor } from './useDesignEditor';

const TIP_DELEGATE =
  'Delegate: work flows down. The delegate may ask its delegator, send a back brief and send a debrief up, never assign work up. Each seat has exactly one delegator, so these lines form a tree.';
const TIP_CONSULT =
  'Consult: communication only, in any direction, including up and sideways. The arrowhead sits on the consultant, whose session is read-only, cannot dispatch and keeps memory across the exchange.';
const TIP_TRANSITIVE =
  'Transitive delegate: a seat delegates to a seat further down through the one between, skipping the middle seat. It cannot coexist with a direct delegate line between the same pair. Parked; not available yet.';

const legendItem = 'inline-flex cursor-help items-center gap-1.5 whitespace-nowrap';

/* The two line kinds as drawn on the canvas, each with its meaning on hover. */
const Legend = (): ReactElement => (
  <div className="flex min-h-[42px] flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-label text-dim">
    <Tooltip content={TIP_DELEGATE}>
      <span tabIndex={0} className={legendItem}>
        <svg
          viewBox="0 0 34 10"
          className="h-2.5 w-[34px] flex-none overflow-visible"
          aria-hidden="true"
        >
          <path d="M1 5H24" className="stroke-line-delegate" strokeWidth="1.75" fill="none" />
          <path d="M23.5 1.5L32 5L23.5 8.5z" className="fill-line-delegate" />
          <circle cx="1.8" cy="5" r="2.2" className="fill-line-delegate" />
        </svg>
        Delegate · blue, solid
      </span>
    </Tooltip>
    <Tooltip content={TIP_CONSULT}>
      <span tabIndex={0} className={legendItem}>
        <svg
          viewBox="0 0 34 10"
          className="h-2.5 w-[34px] flex-none overflow-visible"
          aria-hidden="true"
        >
          <path
            d="M4.5 5H25"
            className="stroke-line-consult"
            strokeWidth="1.75"
            strokeDasharray="5 3.5"
            fill="none"
          />
          <path
            d="M24 1.8L31 5L24 8.2"
            className="stroke-line-consult"
            strokeWidth="1.6"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="2.4"
            cy="5"
            r="2.2"
            className="fill-region stroke-line-consult"
            strokeWidth="1.3"
          />
        </svg>
        Consult · purple, dashed
      </span>
    </Tooltip>
    <Tooltip content={TIP_TRANSITIVE}>
      <span tabIndex={0} className="inline-flex cursor-help">
        <Badge tone="outline" className="[border-style:dashed] opacity-60">
          Transitive delegate · later
        </Badge>
      </span>
    </Tooltip>
    <span className="flex-1" />
    <span className="text-faint">
      Drag a seat to move it · drag from a handle to draw a line · click a line to edit it
    </span>
  </div>
);

const Rules = (): ReactElement => (
  <div className="flex-none border-t border-line bg-rail px-3 py-[9px] text-small text-dim">
    <em className="mr-2 text-micro font-medium tracking-[0.06em] text-faint uppercase not-italic">
      Rules
    </em>
    The editor refuses a delegate line that makes a loop or points up, and says why. A chart edit
    reaches only sessions started afterwards.
  </div>
);

interface DesignViewProps {
  readonly view: OrgView;
  readonly onViewChange: (view: OrgView) => void;
  /** The camera as the person left it, so coming back to Design finds the chart where it was. */
  readonly savedView: View | null;
  readonly onSaveView: (view: View) => void;
}

const Shell = ({
  view,
  onViewChange,
  children,
}: Pick<DesignViewProps, 'view' | 'onViewChange'> & {
  readonly children: ReactElement;
}): ReactElement => (
  <div className="flex h-full min-h-0 flex-col">
    <OrgHeader view={view} onViewChange={onViewChange} />
    <div className="min-h-0 flex-1 bg-region">{children}</div>
  </div>
);

/* Removing a seat is confirmed first: it takes every line of the seat with it. */
const RemoveSeatDialog = ({ editor }: { readonly editor: DesignEditor }): ReactElement => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = editor.removing === null ? '' : (editor.seats.get(editor.removing)?.name ?? '');
  return (
    <DeleteDialog
      open={editor.removing !== null}
      onOpenChange={(open) => {
        if (!open) {
          editor.cancelRemove();
          setError(null);
        }
      }}
      title={`Remove the ${name} seat?`}
      description={`This removes the seat and every line to or from it. Seats below it stay in the chart as top-level seats, directly under you. The ${name} agent itself is not deleted. This cannot be undone.`}
      pending={pending}
      error={error}
      onConfirm={() => {
        setPending(true);
        inBackground(
          editor.confirmRemoveSeat().then((reason) => {
            setPending(false);
            setError(reason);
          }),
        );
      }}
    />
  );
};

/* The agents with no seat yet, each placed in the middle of the view when picked. */
const AddSeatMenu = ({ editor }: { readonly editor: DesignEditor }): ReactElement => (
  <Menu
    aria-label="Agents without a seat"
    trigger={
      <Button variant="secondary" size="sm" disabled={editor.unseated.length === 0}>
        Add seat
      </Button>
    }
    items={editor.unseated.map((agent) => ({
      label: agent.name,
      detail: agent.defaultModel,
      onSelect: () => editor.addSeat(agent),
    }))}
    hint="Each agent has one seat. The seat appears in the middle of the view, directly under you."
  />
);

const Editor = ({
  view,
  onViewChange,
  savedView,
  onSaveView,
  chart,
  agents,
}: DesignViewProps & {
  readonly chart: OrgChart;
  readonly agents: ReadonlyArray<Agent>;
}): ReactElement => {
  const canvas = useRef<CanvasApi>(null);
  const editor = useDesignEditor(chart, agents, canvas);
  const { drawing, seats } = editor;
  const seatCount = drawing.seats.length;
  const depth = chartDepth(
    drawing.seats.map((seat) => seat.id),
    drawing.lines,
  );
  const below = new Set(
    chart.lines.filter((line) => line.kind === 'delegate').map((line) => line.toSeatId),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <OrgHeader
        view={view}
        onViewChange={onViewChange}
        chips={
          <Badge>
            {seatCount} {seatCount === 1 ? 'seat' : 'seats'} · {depth}{' '}
            {depth === 1 ? 'level' : 'levels'} deep
          </Badge>
        }
        note="Every edit saves as you make it. It reaches only sessions started afterwards."
        actions={<AddSeatMenu editor={editor} />}
      />
      <Regions
        columns="minmax(0,1fr) 322px"
        className="max-lg:grid-cols-1 max-lg:grid-rows-[minmax(480px,70vh)_auto]"
      >
        <Panel tone="work" aria-label="Org chart canvas">
          <Legend />
          <div className="relative min-h-0 flex-1">
            <ChartCanvas
              canvasRef={canvas}
              chart={chart}
              editor={editor}
              savedView={savedView}
              onSaveView={onSaveView}
            />
          </div>
          <Rules />
        </Panel>
        <Panel tone="rail" aria-label="Selection">
          <Inspector
            selection={editor.selection}
            seats={seats}
            lines={chart.lines}
            consultCount={chart.lines.filter((line) => line.kind === 'consult').length}
            topLevel={drawing.seats.filter((seat) => !below.has(seat.id)).map((seat) => seat.id)}
            actions={editor.actions}
          />
        </Panel>
      </Regions>
      <RemoveSeatDialog editor={editor} />
    </div>
  );
};

/**
 * The Design view: the org chart as a free canvas. The owner sits at the top, seats are agent
 * definitions you place and drag (snapped to 8px, saved when dropped), a delegate line is drawn from
 * a seat's bottom handle and a consult line from a side handle, and a drop the chart's rules refuse
 * says why. The side column edits the selected seat or line.
 */
export const DesignView = (props: DesignViewProps): ReactElement => {
  const org = useOrg();
  const agents = useAgents();
  if (org.isPending || agents.isPending) {
    return (
      <Shell {...props}>
        <div className="grid h-full place-items-center">
          <Spinner label="Loading the chart" />
        </div>
      </Shell>
    );
  }
  if (org.isError || agents.isError) {
    return (
      <Shell {...props}>
        <EmptyState
          className="h-full"
          title="The chart could not be loaded"
          description={(org.error ?? agents.error)?.message ?? 'The hub did not answer.'}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                inBackground(Promise.all([org.refetch(), agents.refetch()]));
              }}
            >
              Try again
            </Button>
          }
        />
      </Shell>
    );
  }
  return <Editor {...props} chart={org.data} agents={agents.data} />;
};
