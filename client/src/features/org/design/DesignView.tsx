import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import type { CanvasApi, View } from '@/components/canvas/Canvas';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Menu } from '@/components/ui/Menu';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { useAgents } from '@/features/library/api/queries';
import type { Agent } from '@/features/library/api/types';
import { DeleteDialog } from '@/features/library/components/DeleteDialog';
import { inBackground } from '@/lib/background';

import { useOrg } from '../api/queries';
import type { OrgChart } from '../api/types';
import type { OrgView } from '../OrgHeader';
import { LineLegend } from '../LineKey';
import { OrgHeader } from '../OrgHeader';
import { chartDepth, unattachedIds } from '../logic/chart';
import { ChartCanvas } from './ChartCanvas';
import { Inspector } from './Inspector';
import { RemoveGroupDialog } from './RemoveGroupDialog';
import { lineRemovalText } from './useEditActions';
import { useDesignEditor } from './useDesignEditor';
import { useOpenGroupFromAddress } from './useOpenGroupFromAddress';
import type { DesignEditor } from './useDesignEditor';

const Rules = (): ReactElement => (
  <div className="flex-none border-t border-line bg-rail px-3 py-[9px] text-small text-dim">
    <em className="mr-2 text-micro font-medium tracking-[0.06em] text-faint uppercase not-italic">
      Rules
    </em>
    The editor refuses a delegate line that makes a loop, points back up its own chain, or leads a
    seat at its own level or above, and says why. A chart edit reaches a running session with its
    next message.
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

/* What removing seats leaves behind: how many other seats end up attached to nothing. */
const leftUnattached = (count: number): string =>
  count === 0
    ? 'No other seat is left unattached.'
    : `${count} other ${count === 1 ? 'seat is' : 'seats are'} left with no delegate line and no line from you, and ${count === 1 ? 'becomes' : 'become'} unattached.`;

/* Removing seats is confirmed first: it takes every line of each seat with it. */
const RemoveSeatDialog = ({ editor }: { readonly editor: DesignEditor }): ReactElement => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removing = editor.removing ?? [];
  const names = removing.map((id) => editor.seats.get(id)?.name ?? `seat ${id}`);
  const [only] = names;
  const loose = leftUnattached(editor.removingUnattached);
  const one = names.length === 1 && only !== undefined;
  return (
    <DeleteDialog
      open={editor.removing !== null}
      onOpenChange={(open) => {
        if (!open) {
          editor.cancelRemove();
          setError(null);
        }
      }}
      title={one ? `Remove the ${only} seat?` : `Remove ${names.length} seats?`}
      description={
        one
          ? `This removes the seat and every line to or from it. ${loose} The ${only} agent itself is not deleted. This cannot be undone.`
          : `This removes ${names.join(', ')} and every line to or from them. ${loose} The agents themselves are not deleted. This cannot be undone.`
      }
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

/* Removing a line is confirmed first, the same way: what goes, and what that changes. */
const RemoveLineDialog = ({ editor }: { readonly editor: DesignEditor }): ReactElement => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = editor.removingLine;
  const text =
    target === null
      ? { title: '', description: '' }
      : lineRemovalText(target, editor.drawing, editor.seats);
  return (
    <DeleteDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          editor.cancelRemoveLine();
          setError(null);
        }
      }}
      title={text.title}
      description={text.description}
      pending={pending}
      error={error}
      onConfirm={() => {
        setPending(true);
        inBackground(
          editor.confirmRemoveLine().then((reason) => {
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
    hint="Each agent has one seat. The seat appears in the middle of the view, attached to nothing."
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
  useOpenGroupFromAddress(chart.groups, editor.selectGroup);
  const { drawing, seats } = editor;
  const seatCount = drawing.seats.length;
  const depth = chartDepth(
    drawing.seats.map((seat) => seat.id),
    drawing.lines,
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
        note="Every edit saves as you make it. A running session gets it with its next message."
        actions={<AddSeatMenu editor={editor} />}
      />
      <Regions
        columns="minmax(0,1fr) 322px"
        className="max-lg:grid-cols-1 max-lg:grid-rows-[minmax(480px,70vh)_auto]"
      >
        <Panel tone="work" aria-label="Org chart canvas">
          <LineLegend
            transitive
            hint="Drag a seat to move it · drag empty space to select several · right-drag or Space+drag pans · drag from a handle to draw a line · click a line to edit it"
          />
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
          {/* where a closing confirm puts focus when the button that opened it went with its panel */}
          <div
            data-focus-landing
            tabIndex={-1}
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            <Inspector
              selection={editor.selection}
              seats={seats}
              lines={chart.lines}
              ownerLines={chart.ownerLines}
              ownerName={chart.ownerName}
              consultCount={chart.lines.filter((line) => line.kind === 'consult').length}
              unattached={
                unattachedIds(
                  drawing.seats.map((seat) => seat.id),
                  drawing.lines,
                  drawing.ownerLines,
                ).size
              }
              actions={editor.actions}
              groupTools={editor.groupTools}
            />
          </div>
        </Panel>
      </Regions>
      <RemoveSeatDialog editor={editor} />
      <RemoveLineDialog editor={editor} />
      <RemoveGroupDialog removal={editor.groupRemoval} />
    </div>
  );
};

/**
 * The Design view: the org chart as a free canvas. The owner (You) sits above the seats and draws a
 * line to a seat from its bottom handle, seats are agent definitions you place and drag (snapped to
 * 8px, saved when dropped), a delegate line is drawn from a seat's bottom handle and a consult line
 * from a side handle, and a drop the chart's rules refuse says why. The side column edits the selected seat or line.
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
