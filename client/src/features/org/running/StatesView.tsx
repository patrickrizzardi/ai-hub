import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Panel } from '@/components/ui/Panel';

import {
  ConsultSwatch,
  ObserveSwatch,
  DelegateSwatch,
  MessageSwatch,
  TIP_TRANSITIVE,
  TransitiveSwatch,
} from '../LineKey';
import type { OrgView } from '../OrgHeader';
import { OrgHeader } from '../OrgHeader';
import { LineChip } from './LineChip';
import { SessionGlyph } from './SessionGlyph';
import { SessionNode } from './SessionNode';
import type { RunState } from './sessionTrees';

const Card = ({
  title,
  state,
  children,
}: {
  readonly title: ReactNode;
  readonly state?: RunState;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid content-start gap-[9px] rounded-control bg-rail px-3.5 pt-3 pb-3.5 text-label leading-[1.45] text-dim ring-1 ring-line-solid ring-inset">
    <h3 className="m-0 flex items-center gap-2 text-row leading-[1.2] font-medium text-fg">
      {state === undefined ? null : <SessionGlyph state={state} />}
      {title}
    </h3>
    {children}
  </div>
);

const Heading = ({ children }: { readonly children: string }): ReactElement => (
  <h2 className="m-0 mt-1 -mb-1.5 text-micro leading-none font-medium tracking-[0.06em] text-faint uppercase">
    {children}
  </h2>
);

const Grid = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-3">{children}</div>
);

/** A node drawn as it appears on the canvas, in the page's flow. */
const Sample = ({
  state,
  title,
  startedAt,
}: {
  readonly state: RunState;
  readonly title: string;
  readonly startedAt: string;
}): ReactElement => (
  <SessionNode
    id={`sample-${state}`}
    name="Executor"
    title={title}
    state={state}
    startedAt={startedAt}
    cost="$0.42"
    lead={false}
    selected={false}
  />
);

/**
 * The States view: what a node, a line and a chevron mean in the Running view, drawn with the same
 * node, mark, chip and line swatches the canvas uses, so the key can never drift from the chart.
 */
export const StatesView = ({
  onViewChange,
}: {
  readonly onViewChange: (view: OrgView) => void;
}): ReactElement => {
  // every sample is about 22 minutes old, whenever the page is opened
  const [started] = useState(() => new Date(Date.now() - 22 * 60_000).toISOString());
  return (
    <div className="flex h-full min-h-0 flex-col">
      <OrgHeader
        view="states"
        onViewChange={onViewChange}
        note="What a node, a line and a chevron mean in the Running view"
      />
      <Panel tone="work" aria-label="States" className="flex-1">
        <div className="grid min-h-0 flex-1 content-start gap-[18px] overflow-auto px-5 pt-[18px] pb-7">
          <p className="m-0 max-w-[78ch] text-ui leading-normal text-dim">
            Every session in the Running view is one of these. The dot, the tint and the ring on a
            node say what is happening, and so does its edge: a light circling it means the session
            is working, a ring breathing round it means it wants you. The chevrons on its line say
            what is being sent. Lines keep their colour by type, blue for delegate, purple for
            consult and teal for observe, whatever state the session is in. With reduced motion on,
            the edges stay still.
          </p>
          <Heading>Session states</Heading>
          <Grid>
            <Card title="Running" state="run">
              <p className="m-0">
                Cyan, pulsing dot and a light circling the edge. The session is working now. A
                chevron travels down its line while it is being given a task, and a consult question
                travels toward the consultant.
              </p>
              <Sample state="run" title="Writing client/state/delete.ts" startedAt={started} />
            </Card>
            <Card title="Waiting on agent" state="wait">
              <p className="m-0">
                Hollow dim-cyan dot and a slower, dimmer light circling the edge. It is waiting for
                another agent, not for you: a dispatch still working, or a question it asked.
              </p>
              <Sample
                state="wait"
                title="Waiting on Executor: the delete flow and its tests"
                startedAt={started}
              />
            </Card>
            <Card title="Question" state="wait">
              <p className="m-0">
                A session asks its delegator a question. A chevron travels up with a question chip,
                and the session shows Waiting on agent until it is answered.
              </p>
              <Sample
                state="wait"
                title="Asked Executor: keep the existing names, or follow the new row shape?"
                startedAt={started}
              />
              <div>
                <LineChip kind="question" placed={false} />
              </div>
            </Card>
            <Card title="Needs you" state="need">
              <p className="m-0">
                Amber dot and tint, and an amber ring breathing fast. Only you can unblock it: a
                question to you, or a startup back brief waiting for your approval. With an agent as
                the delegator it reads Waiting on agent instead.
              </p>
              <Sample
                state="need"
                title="Asked you: round invoice totals per line or per invoice?"
                startedAt={started}
              />
            </Card>
            <Card title="Back brief" state="need">
              <p className="m-0">
                A session started with a back brief restates its task and waits. The line from its
                delegator carries a back brief chip until it is approved or answered with an
                addendum.
              </p>
              <Sample
                state="need"
                title="Back brief sent: waiting for approval to start"
                startedAt={started}
              />
              <div>
                <LineChip kind="backBrief" placed={false} />
              </div>
            </Card>
            <Card title="Stalled" state="stall">
              <p className="m-0">
                Amber dashed ring, with a red ring breathing slowly round it. No activity past the
                stall timeout. Nothing moves on its line, because nothing is moving.
              </p>
              <Sample state="stall" title="Stalled: the hub stopped it" startedAt={started} />
            </Card>
            <Card title="Failed" state="fail">
              <p className="m-0">
                Red ring, and one red debrief chevron travels up to tell the delegator.
              </p>
              <Sample
                state="fail"
                title="bun test: 3 failing in invoices.test.ts"
                startedAt={started}
              />
              <div>
                <LineChip kind="failed" placed={false} />
              </div>
            </Card>
            <Card title="Finished" state="done">
              <p className="m-0">
                Green check, dimmed. A green debrief chevron travels up to the delegator, then the
                session rests and its line fades.
              </p>
              <Sample
                state="done"
                title="Sent its debrief to Software architect"
                startedAt={started}
              />
            </Card>
            <Card title="Stopped or interrupted" state="stop">
              <p className="m-0">
                Grey square, dimmed. You stopped it, or it was interrupted. Idle sessions, open with
                nothing to do, show a grey dot.
              </p>
              <Sample state="stop" title="Stopped by you" startedAt={started} />
            </Card>
          </Grid>
          <Heading>Lines</Heading>
          <Grid>
            <Card
              title={
                <>
                  <DelegateSwatch />
                  Delegate
                </>
              }
            >
              <p className="m-0">
                Blue, solid, leaving the bottom of the delegator and entering the top of its
                delegate. Work flows down; the delegate may ask, send a back brief and send a
                debrief up.
              </p>
            </Card>
            <Card
              title={
                <>
                  <ConsultSwatch />
                  Consult
                </>
              }
            >
              <p className="m-0">
                Purple, dashed, leaving the side of the seat that asks, with the arrowhead on the
                consultant. Communication only, in any direction; the consultant is read-only and
                keeps memory across the exchange.
              </p>
            </Card>
            <Card
              title={
                <>
                  <ObserveSwatch />
                  Observe
                </>
              }
            >
              <p className="m-0">
                Teal, dotted, leaving the side of the observer with a diamond on the agent it
                watches. The observer reads what that agent says, thinking included, and can only
                send suggestions into its sessions.
              </p>
            </Card>
            <Card
              title={
                <>
                  <MessageSwatch />
                  Message
                </>
              }
            >
              <p className="m-0">
                A chevron moving along a line is a message, travelling in the direction it points:
                tasks down, questions and debriefs up. It takes its line&apos;s colour, blue on a
                delegate line and purple on a consult, so you can see which kind of talk is live.
                Red, amber and green chevrons are failures, back briefs and debriefs.
              </p>
            </Card>
            <Card
              title={
                <>
                  <TransitiveSwatch />
                  Transitive delegate · later
                </>
              }
            >
              <p className="m-0">{TIP_TRANSITIVE}</p>
            </Card>
          </Grid>
        </div>
      </Panel>
    </div>
  );
};
