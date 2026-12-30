import { plural } from '@/lib/words';
import type { ComponentProps, ReactElement } from 'react';
import { useRef, useState } from 'react';

import type { CanvasApi, View } from '@/components/canvas/Canvas';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';

import { LineLegend } from '../LineKey';
import type { OrgView } from '../OrgHeader';
import { OrgHeader } from '../OrgHeader';
import { NODE_H, NODE_W } from './layout';
import { RunningCanvas } from './RunningCanvas';
import { RunningSide } from './RunningSide';
import { ATTENTION } from './runStates';
import { StateKey } from './StateKey';
import type { Running, RunningChart } from './useRunning';
import { useRunning, useRunningChart } from './useRunning';

interface RunningViewProps {
  readonly onViewChange: (view: OrgView) => void;
  /** The camera as the person left it, so coming back to Running finds the chart where it was. */
  readonly savedView: View | null;
  readonly onSaveView: (view: View) => void;
}

/**
 * The canvas, or the spinner and the error that stand in for it while the sessions load or fail
 * to; the spinner stays while their first chart is drawn.
 */
const RunningBody = ({
  running,
  chart,
  ...canvas
}: Omit<ComponentProps<typeof RunningCanvas>, 'running' | 'chart'> & {
  readonly running: Running;
  readonly chart: RunningChart;
}): ReactElement => {
  if (running.status === 'pending' || chart.drawing) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner label="Loading the sessions" />
      </div>
    );
  }
  if (running.status === 'error') {
    return (
      <EmptyState
        className="h-full"
        title="The sessions could not be loaded"
        description={running.failure ?? 'The hub did not answer.'}
        action={
          <Button variant="secondary" onClick={running.retry}>
            Try again
          </Button>
        }
      />
    );
  }
  return <RunningCanvas running={running} chart={chart} {...canvas} />;
};

/**
 * The Running view of the Org chart: one tree per project lead on the shared canvas, with the
 * session with no project that started them drawn above, live from the sessions the hub pushes
 * and with the "Running now" column beside it. Clicking a session traces its path back to the
 * top and opens its detail; the detail links to the Sessions page.
 */
export const RunningView = ({
  onViewChange,
  savedView,
  onSaveView,
}: RunningViewProps): ReactElement => {
  const running = useRunning();
  const chart = useRunningChart(running);
  const canvas = useRef<CanvasApi>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const selectedId = picked !== null && running.sessions.has(picked) ? picked : null;
  const nodes = [...running.sessions.values()];
  const attention = nodes.filter((node) => ATTENTION.has(node.state)).length;
  const projects = new Set(nodes.flatMap((node) => node.projectId ?? [])).size;

  // a row in the column flies the camera to its session; a click on the canvas already has it in view
  const jumpTo = (id: string): void => {
    setPicked(id);
    const box = chart.layout.boxes[id];
    if (box !== undefined) {
      canvas.current?.centreOn(box.x + NODE_W / 2, box.y + NODE_H / 2);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <OrgHeader
        view="running"
        onViewChange={onViewChange}
        chips={
          <>
            <Badge tone="accent">
              {plural(nodes.length, 'session')} · {projects}{' '}
              {projects === 1 ? 'project' : 'projects'}
            </Badge>
            {attention === 0 ? null : <Badge tone="warn">{attention} need a look</Badge>}
          </>
        }
        note="Live, one tree per project, rooted at the session that started the work"
      />
      <Regions
        columns="minmax(0,1fr) 322px"
        className="max-lg:grid-cols-1 max-lg:grid-rows-[minmax(420px,70vh)_auto]"
      >
        <Panel tone="work" aria-label="Running sessions">
          <LineLegend hint="Click a session to trace its path back to the start" />
          <div className="relative min-h-0 flex-1">
            <RunningBody
              running={running}
              chart={chart}
              selectedId={selectedId}
              onSelect={setPicked}
              canvasRef={canvas}
              savedView={savedView}
              onSaveView={onSaveView}
            />
          </div>
          <StateKey />
        </Panel>
        <Panel tone="rail" aria-label="Running now">
          <RunningSide running={running} selectedId={selectedId} onSelect={jumpTo} />
        </Panel>
      </Regions>
    </div>
  );
};
