import type { ReactElement } from 'react';

import { Canvas } from '@/components/canvas/Canvas';
import type { View } from '@/components/canvas/Canvas';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, PanelHeader, Regions } from '@/components/ui/Panel';

import type { OrgView } from './OrgHeader';
import { OrgHeader } from './OrgHeader';

interface LiveViewProps {
  readonly view: 'running' | 'states';
  readonly onViewChange: (view: OrgView) => void;
  readonly savedView: View | null;
  readonly onSaveView: (view: View) => void;
}

const waiting = (
  <EmptyState
    title="The live view arrives with the live session feed"
    description="Running shows each project's sessions as a tree and animates the lines as they dispatch. It needs the hub to push session changes, which is not built yet."
  />
);

/*
 * The frame of the Running and States views, held until the backend pushes session updates and
 * flow events: the same header, canvas and side column the finished views sit in, with a note in
 * place of the sessions. The canvas is the one the Design view draws on, so Running reuses it as is.
 */
export const LiveViews = ({
  view,
  onViewChange,
  savedView,
  onSaveView,
}: LiveViewProps): ReactElement => (
  <div className="flex h-full min-h-0 flex-col">
    <OrgHeader
      view={view}
      onViewChange={onViewChange}
      note={
        view === 'running'
          ? 'Live, one tree per project, rooted at the session that started the work'
          : 'What a node, a line and a chevron mean in the Running view'
      }
    />
    {view === 'running' ? (
      <Regions
        columns="minmax(0,1fr) 322px"
        className="max-lg:grid-cols-1 max-lg:grid-rows-[minmax(420px,70vh)_auto]"
      >
        <Panel tone="work" aria-label="Running sessions canvas">
          <div className="relative min-h-0 flex-1">
            <Canvas
              label="Running sessions canvas. Drag empty space to pan, Control and scroll to zoom."
              items={[]}
              initialView={savedView}
              onViewChange={onSaveView}
              overlay={() => (
                <div className="pointer-events-none absolute inset-0 grid place-items-center">
                  {waiting}
                </div>
              )}
            >
              {null}
            </Canvas>
          </div>
        </Panel>
        <Panel tone="rail" aria-label="Running now">
          <PanelHeader
            title="Running now"
            subtitle="Nothing to show until sessions are pushed live."
          />
        </Panel>
      </Regions>
    ) : (
      <Panel tone="work" className="flex-1">
        {waiting}
      </Panel>
    )}
  </div>
);
