import { hubSettingSpecs } from '@shared/validation/HubSettings';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Switch } from '@/components/ui/Switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { useAgent } from '@/features/library/api/queries';
import { cx } from '@/lib/cx';

import type { LinePatch, OrgLine, OrgOwnerLine } from '../api/types';
import { ownerLabel } from '../logic/chart';
import { GroupLabel, Header } from '../SideHeader';

export interface SeatInfo {
  readonly id: number;
  readonly agentId: number;
  readonly name: string;
  readonly model: string;
  readonly description: string | null;
  readonly maxRunning: number | null;
}

/** What a write from the inspector answers: null when it went through, else the reason to show. */
type Outcome = Promise<string | null>;

export interface InspectorActions {
  readonly setMaxRunning: (seatId: number, maxRunning: number | null) => Outcome;
  /** Opens the confirm for removing a seat (the page owns it, so the Delete key opens it too). */
  readonly askRemoveSeat: (seatId: number) => void;
  readonly patchLine: (lineId: number, body: LinePatch) => Outcome;
  readonly removeLine: (lineId: number) => Outcome;
  readonly selectLine: (lineId: number) => void;
  readonly removeOwnerLine: (ownerLineId: number) => Outcome;
  readonly selectOwnerLine: (ownerLineId: number) => void;
}

export type Selection =
  | { readonly kind: 'seat'; readonly id: number }
  | { readonly kind: 'owner' }
  | { readonly kind: 'line'; readonly id: number }
  | { readonly kind: 'ownerLine'; readonly id: number }
  | null;

interface InspectorProps {
  readonly selection: Selection;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly lines: ReadonlyArray<OrgLine>;
  readonly ownerLines: ReadonlyArray<OrgOwnerLine>;
  /** The account's name; empty when it has none. */
  readonly ownerName: string;
  readonly consultCount: number;
  /** How many seats have no delegate line in or out and no line from the owner. */
  readonly unattached: number;
  readonly actions: InspectorActions;
}

const tabs = 'px-3.5';

const lineSwatch = {
  delegate: (
    <svg
      viewBox="0 0 16 10"
      className="h-2.5 w-[18px] overflow-visible text-line-delegate"
      aria-hidden="true"
    >
      <path d="M0 5H11" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path d="M10.5 1.5L15.5 5L10.5 8.5z" fill="currentColor" />
    </svg>
  ),
  consult: (
    <svg
      viewBox="0 0 16 10"
      className="h-2.5 w-[18px] overflow-visible text-line-consult"
      aria-hidden="true"
    >
      <path
        d="M0 5H12"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeDasharray="3 2.5"
        fill="none"
      />
      <path
        d="M10.5 1.8L14.8 5L10.5 8.2"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
};

interface LineRowProps {
  readonly kind: 'delegate' | 'consult';
  readonly label: string;
  readonly name: string;
  readonly tag?: ReactNode;
  readonly onSelect: () => void;
}

/* One line of a seat, as a row that opens the line. */
const LineRow = ({ kind, label, name, tag, onSelect }: LineRowProps): ReactElement => (
  <button
    type="button"
    onClick={onSelect}
    className="grid min-h-[30px] w-full cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 rounded-control border-0 bg-transparent px-2 py-1 text-left text-ui hover:bg-surface-2"
  >
    <span className="grid place-items-center">{lineSwatch[kind]}</span>
    <span className="min-w-0 truncate">
      <small className="mr-2 text-small text-faint">{label}</small>
      {name}
    </span>
    {tag}
  </button>
);

const useOutcome = (): {
  readonly error: string | null;
  readonly run: (work: Outcome) => Promise<void>;
} => {
  const [error, setError] = useState<string | null>(null);
  return {
    error,
    run: async (work) => setError(await work),
  };
};

/* The cap on how many sessions of a seat run at once: saved when the field is left or Enter is pressed. */
const CapField = ({
  seat,
  onSave,
}: {
  readonly seat: SeatInfo;
  readonly onSave: InspectorActions['setMaxRunning'];
}): ReactElement => {
  const [draft, setDraft] = useState(seat.maxRunning === null ? '' : String(seat.maxRunning));
  const { error, run } = useOutcome();
  const { min, max } = hubSettingSpecs.maxRunningSessions;
  const commit = async (): Promise<void> => {
    const trimmed = draft.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    if (value === seat.maxRunning) {
      return;
    }
    if (value !== null && (!Number.isInteger(value) || value < min || value > max)) {
      await run(
        Promise.resolve(`A cap is a whole number from ${min} to ${max}, or empty for no cap.`),
      );
      return;
    }
    await run(onSave(seat.id, value));
  };
  return (
    <Field
      label="Concurrent sessions cap"
      aside={<span className="font-normal text-faint">optional</span>}
    >
      {(id) => (
        <>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <TextInput
              id={id}
              inputMode="numeric"
              placeholder="No cap"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => void commit()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                }
              }}
              className="w-[78px]! px-[9px]! py-[7px]! font-mono text-ui!"
            />
            <span className="text-label text-dim">sessions of this seat at once</span>
          </div>
          <small className="text-small leading-[1.45] text-faint">
            Empty means no cap. Depth is never capped. The running-sessions limit for the whole hub
            is set in Settings.
          </small>
          {error === null ? null : <InlineNotice tone="warn">{error}</InlineNotice>}
        </>
      )}
    </Field>
  );
};

/* The hub's text about the seat's agent's lines, as the server worked it out (the agent's own GET). */
const LineContext = ({ agent }: { readonly agent: ReturnType<typeof useAgent> }): ReactElement => {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set([0]));
  if (!agent.isSuccess) {
    return (
      <p className="m-0 px-3.5 py-3.5 text-label text-dim">
        {agent.isError ? 'The line context could not be loaded.' : 'Loading the line context…'}
      </p>
    );
  }
  const blocks = agent.data.contextBreakdown.lineContext;
  if (blocks.length === 0) {
    return (
      <p className="m-0 px-3.5 py-3.5 text-label leading-normal text-dim">
        This seat has no lines yet, so the hub adds nothing to its prompt.
      </p>
    );
  }
  return (
    <div>
      {blocks.map((block, index) => (
        <div key={`${block.kind}${index}`} className="border-b border-line">
          <button
            type="button"
            aria-expanded={open.has(index)}
            onClick={() =>
              setOpen((was) => {
                const next = new Set(was);
                if (next.has(index)) {
                  next.delete(index);
                } else {
                  next.add(index);
                }
                return next;
              })
            }
            className="grid w-full cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-2 border-0 bg-transparent px-3.5 py-[9px] text-left text-ui hover:bg-surface-2"
          >
            <Icon
              name="chevron"
              size={13}
              className={cx('text-faint transition-transform', open.has(index) && 'rotate-90')}
            />
            <span>{block.title}</span>
            <span className="font-mono text-small text-dim">
              {block.tokens === null ? 'measuring' : `${block.tokens} tok`}
            </span>
          </button>
          {open.has(index) ? (
            <pre className="mx-3.5 mt-0 mb-2.5 overflow-auto rounded-control bg-bg px-2.5 py-[9px] font-mono text-small leading-[1.6] break-words whitespace-pre-wrap text-dim shadow-[inset_2px_0_0_var(--color-acc-deep)]">
              {block.text}
            </pre>
          ) : null}
        </div>
      ))}
      <div className="grid gap-1.5 px-3.5 pt-2.5 pb-3 text-label text-dim">
        <div className="flex justify-between text-ui text-fg">
          <span>Added by the hub</span>
          <b className="font-mono font-medium">
            {blocks.reduce((sum, block) => sum + (block.tokens ?? 0), 0)} tok · {blocks.length}{' '}
            {blocks.length === 1 ? 'block' : 'blocks'}
          </b>
        </div>
        <span>A chart edit reaches only sessions started afterwards.</span>
      </div>
    </div>
  );
};

const SeatPanel = ({
  seat,
  lines,
  ownerLine,
  seats,
  actions,
}: {
  readonly seat: SeatInfo;
  readonly lines: ReadonlyArray<OrgLine>;
  readonly ownerLine: OrgOwnerLine | undefined;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => {
  const [tab, setTab] = useState('seat');
  const agent = useAgent(seat.agentId);
  const blocks = agent.data?.contextBreakdown.lineContext;
  const contextTokens = blocks?.reduce((sum, block) => sum + (block.tokens ?? 0), 0);
  const name = (id: number): string => seats.get(id)?.name ?? `seat ${id}`;
  const mine = lines.filter((line) => line.fromSeatId === seat.id || line.toSeatId === seat.id);
  const attached = ownerLine !== undefined || mine.some((line) => line.kind === 'delegate');
  const delegator = mine.find((line) => line.kind === 'delegate' && line.toSeatId === seat.id);
  const rows = [
    ...(ownerLine === undefined
      ? []
      : [
          <LineRow
            key={`o${ownerLine.id}`}
            kind="delegate"
            label="Reports to"
            name="you"
            tag={<Badge size="sm">owner line</Badge>}
            onSelect={() => actions.selectOwnerLine(ownerLine.id)}
          />,
        ]),
    ...(delegator === undefined
      ? []
      : [
          <LineRow
            key={`l${delegator.id}`}
            kind="delegate"
            label="Delegator"
            name={name(delegator.fromSeatId)}
            tag={<BackBriefTag on={delegator.backBrief} />}
            onSelect={() => actions.selectLine(delegator.id)}
          />,
        ]),
    ...mine
      .filter((line) => line.kind === 'delegate' && line.fromSeatId === seat.id)
      .map((line) => (
        <LineRow
          key={`l${line.id}`}
          kind="delegate"
          label="Delegates to"
          name={name(line.toSeatId)}
          tag={line.backBrief ? <BackBriefTag on /> : undefined}
          onSelect={() => actions.selectLine(line.id)}
        />
      )),
    ...mine
      .filter((line) => line.kind === 'consult')
      .map((line) => (
        <LineRow
          key={`l${line.id}`}
          kind="consult"
          label={line.fromSeatId === seat.id ? 'Asks' : 'Asked by'}
          name={name(line.fromSeatId === seat.id ? line.toSeatId : line.fromSeatId)}
          tag={<Badge size="sm">consult</Badge>}
          onSelect={() => actions.selectLine(line.id)}
        />
      )),
  ];
  return (
    <>
      <Header
        title={seat.name}
        chips={
          <>
            <Badge mono>{seat.model}</Badge>
            {attached ? null : <Badge tone="warn">unattached</Badge>}
          </>
        }
        meta="agent definition"
      >
        {seat.description ?? 'This agent has no description.'}
        <span className="mt-1.5 block">
          <Link
            to={`/library?section=agents&id=${seat.agentId}`}
            className="text-label whitespace-nowrap text-acc hover:text-acc-2"
          >
            Open definition in Library →
          </Link>
        </span>
      </Header>
      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className={tabs}>
          <TabsTrigger value="seat">Seat</TabsTrigger>
          <TabsTrigger
            value="context"
            {...(contextTokens === undefined ? {} : { count: contextTokens })}
          >
            Line context
          </TabsTrigger>
        </TabsList>
        <TabsContent value="seat" className="min-h-0 flex-1 overflow-auto">
          <div className="border-b border-line px-3.5 py-[11px]">
            <CapField
              key={`${seat.id}:${seat.maxRunning ?? ''}`}
              seat={seat}
              onSave={actions.setMaxRunning}
            />
          </div>
          <GroupLabel label="Lines" count={rows.length} />
          <div className="grid gap-0.5 px-3.5 pb-1">
            {rows.length > 0 ? (
              rows
            ) : (
              <p className="m-0 py-1.5 text-label text-dim">
                This seat is attached to nothing. Drag a line from You or another seat's bottom
                handle onto it to attach it, or drag from its own bottom handle to delegate, or from
                a side handle to consult.
              </p>
            )}
          </div>
          <div className="grid gap-1.5 border-t border-line px-3.5 py-[11px]">
            <div className="flex justify-between text-label font-medium text-dim">
              <span>Hub-added context</span>
              <b className="font-mono font-medium text-fg">
                {contextTokens === undefined ? '…' : `${contextTokens} tok`}
              </b>
            </div>
            <small className="text-small leading-[1.45] text-faint">
              Each line adds text to this seat's prompt.{' '}
              <button
                type="button"
                onClick={() => setTab('context')}
                className="cursor-pointer border-0 bg-transparent p-0 text-small text-acc hover:text-acc-2"
              >
                Preview the exact text →
              </button>
            </small>
          </div>
          <div className="px-3.5 py-[11px]">
            <Tooltip content="Removes the seat and its lines. Its delegates become unattached.">
              <Button variant="danger" size="sm" onClick={() => actions.askRemoveSeat(seat.id)}>
                Remove seat
              </Button>
            </Tooltip>
          </div>
        </TabsContent>
        <TabsContent value="context" className="min-h-0 flex-1 overflow-auto">
          <LineContext agent={agent} />
        </TabsContent>
      </Tabs>
    </>
  );
};

const BackBriefTag = ({ on }: { readonly on: boolean }): ReactElement => (
  <Tooltip content="Startup back brief: the delegate restates the task and waits for its delegator before it starts.">
    <Badge tabIndex={0} size="sm" tone={on ? 'accent' : 'neutral'}>
      {on ? 'back brief on' : 'back brief off'}
    </Badge>
  </Tooltip>
);

const LinePanel = ({
  line,
  seats,
  actions,
}: {
  readonly line: OrgLine;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => {
  const { error, run } = useOutcome();
  const consult = line.kind === 'consult';
  const from = seats.get(line.fromSeatId)?.name ?? `seat ${line.fromSeatId}`;
  const to = seats.get(line.toSeatId)?.name ?? `seat ${line.toSeatId}`;
  return (
    <>
      <Header
        title={consult ? 'Consult line' : 'Delegate line'}
        chips={
          <Badge
            tone="neutral"
            className={consult ? 'text-line-consult!' : 'bg-acc-soft! text-line-delegate!'}
          >
            {consult ? 'purple, dashed' : 'blue, solid'}
          </Badge>
        }
        meta={`${from} ${consult ? 'asks' : '→'} ${to}`}
      >
        {consult
          ? `Communication only, in any direction. ${to} answers read-only: it cannot dispatch, and it keeps memory across the exchange.`
          : `Work flows down. ${to} may ask ${from} questions, send a back brief and send a debrief up, but never assign work up.`}
      </Header>
      <div className="min-h-0 flex-1 overflow-auto">
        {consult ? (
          <div className="grid gap-[7px] border-b border-line px-3.5 py-[11px]">
            <div className="text-label font-medium text-dim">Asking seat</div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
              <Badge>{from}</Badge>
              <span className="text-dim">asks</span>
              <Badge>{to}</Badge>
              <Tooltip content="Swap which seat asks and which answers. Consult lines may point up, down or sideways.">
                <Button
                  variant="secondary"
                  size="sm"
                  className="ml-auto"
                  onClick={() =>
                    void run(
                      actions.patchLine(line.id, {
                        fromSeatId: line.toSeatId,
                        toSeatId: line.fromSeatId,
                      }),
                    )
                  }
                >
                  Swap
                </Button>
              </Tooltip>
            </div>
            <small className="text-small leading-[1.45] text-faint">
              The arrowhead sits on the consultant. Consult lines are exempt from the loop and
              upward rules.
            </small>
          </div>
        ) : (
          <div className="grid gap-[7px] border-b border-line px-1 py-[11px]">
            <Switch
              checked={line.backBrief}
              onCheckedChange={(on) => void run(actions.patchLine(line.id, { backBrief: on }))}
              label="Startup back brief"
              description={`Off by default. When on, ${to} restates the task before it starts, and ${from} approves it or sends an addendum.`}
            />
            <Switch
              checked={line.closingChecklist}
              onCheckedChange={(on) =>
                void run(actions.patchLine(line.id, { closingChecklist: on }))
              }
              label="Closing checklist"
              description={`On by default. When on, ${to} ends its closing reply with what it did and did not do.`}
            />
          </div>
        )}
        <div className="grid gap-[7px] border-b border-line px-3.5 py-[11px]">
          <div className="text-label font-medium text-dim">
            {consult ? "The consultant's session" : 'What can travel on this line'}
          </div>
          <div
            className={cx(
              'grid gap-px overflow-hidden rounded-control bg-line text-small',
              !consult && 'grid-cols-2',
            )}
          >
            {(consult
              ? [
                  ['Read-only', 'No edits, no dispatches'],
                  ['Keeps memory', 'Across the whole exchange, until it ends'],
                ]
              : [
                  ['↓ Down', `Tasks and addenda, from ${from}`],
                  ['↑ Up', `Questions, the back brief and the debrief, from ${to}`],
                ]
            ).map(([head, body]) => (
              <div key={head} className="grid gap-1 bg-rail px-2.5 py-2 leading-[1.4] text-dim">
                <b className="font-mono text-micro leading-none font-medium tracking-[0.04em] text-fg uppercase">
                  {head}
                </b>
                {body}
              </div>
            ))}
          </div>
          {consult ? null : (
            <small className="text-small leading-[1.45] text-faint">
              Assigning work up is not possible on a delegate line; use a consult line to ask
              upward.
            </small>
          )}
        </div>
        <div className="grid gap-2 px-3.5 py-[11px]">
          <div className="flex flex-wrap gap-1.5">
            {consult ? null : (
              <Tooltip content="A consult is always allowed; a delegate line is not, if it would make a loop. The seat is left with no delegator.">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    void run(actions.patchLine(line.id, { kind: 'consult', backBrief: false }))
                  }
                >
                  Change to consult
                </Button>
              </Tooltip>
            )}
            <Button
              variant="danger"
              size="sm"
              onClick={() => void run(actions.removeLine(line.id))}
            >
              Delete line
            </Button>
          </div>
          {error === null ? null : <InlineNotice tone="warn">{error}</InlineNotice>}
        </div>
      </div>
    </>
  );
};

/* The line from the owner to a seat: what it changes, and a way to remove it. */
const OwnerLinePanel = ({
  line,
  ownerName,
  seats,
  actions,
}: {
  readonly line: OrgOwnerLine;
  readonly ownerName: string;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => {
  const { error, run } = useOutcome();
  const owner = ownerLabel(ownerName);
  const to = seats.get(line.seatId)?.name ?? `seat ${line.seatId}`;
  return (
    <>
      <Header
        title="Line from you"
        chips={
          <Badge tone="neutral" className="bg-acc-soft! text-line-delegate!">
            blue, solid
          </Badge>
        }
        meta={`${owner} → ${to}`}
      >
        {`${to} is told your name and that it reports to you. This line changes only what it is told, not who can start it: anyone can still start any agent from the panel. It is never a delegator, so ${to} can still take a delegate line from another seat.`}
      </Header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid gap-2 px-3.5 py-[11px]">
          <div className="flex flex-wrap gap-1.5">
            <Tooltip content="Removes the line. The seat stays and is unattached again if it has no other line.">
              <Button
                variant="danger"
                size="sm"
                onClick={() => void run(actions.removeOwnerLine(line.id))}
              >
                Remove line
              </Button>
            </Tooltip>
          </div>
          {error === null ? null : <InlineNotice tone="warn">{error}</InlineNotice>}
        </div>
      </div>
    </>
  );
};

/* The owner: who the seats' agents are told they report to, and the seats with a line from you. */
const OwnerPanel = ({
  ownerName,
  ownerLines,
  seats,
  actions,
}: {
  readonly ownerName: string;
  readonly ownerLines: ReadonlyArray<OrgOwnerLine>;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly actions: InspectorActions;
}): ReactElement => (
  <>
    <Header title={ownerLabel(ownerName)} chips={<Badge>owner</Badge>}>
      The owner is the person using the chart. Agents on the seats below are told your name and that
      they report to you. Anyone can still start any agent from the panel.
    </Header>
    <div className="min-h-0 flex-1 overflow-auto">
      <GroupLabel label="Seats reporting to you" count={ownerLines.length} />
      <div className="grid gap-0.5 px-3.5 pb-1">
        {ownerLines.length > 0 ? (
          ownerLines.map((line) => (
            <LineRow
              key={line.id}
              kind="delegate"
              label="Line to"
              name={seats.get(line.seatId)?.name ?? `seat ${line.seatId}`}
              onSelect={() => actions.selectOwnerLine(line.id)}
            />
          ))
        ) : (
          <p className="m-0 py-1.5 text-label text-dim">
            No seat reports to you yet. Drag from the bottom handle of You onto a seat.
          </p>
        )}
      </div>
    </div>
  </>
);

const ChartPanel = ({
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

/** The side column of the Design view: the selected seat or line, or the chart as a whole. */
export const Inspector = ({
  selection,
  seats,
  lines,
  ownerLines,
  ownerName,
  consultCount,
  unattached,
  actions,
}: InspectorProps): ReactElement => {
  const line =
    selection?.kind === 'line' ? lines.find((row) => row.id === selection.id) : undefined;
  const ownerLine =
    selection?.kind === 'ownerLine' ? ownerLines.find((row) => row.id === selection.id) : undefined;
  const seat = selection?.kind === 'seat' ? seats.get(selection.id) : undefined;
  if (line !== undefined) {
    return <LinePanel key={line.id} line={line} seats={seats} actions={actions} />;
  }
  if (ownerLine !== undefined) {
    return (
      <OwnerLinePanel
        key={`o${ownerLine.id}`}
        line={ownerLine}
        ownerName={ownerName}
        seats={seats}
        actions={actions}
      />
    );
  }
  if (seat !== undefined) {
    return (
      <SeatPanel
        key={seat.id}
        seat={seat}
        lines={lines}
        ownerLine={ownerLines.find((row) => row.seatId === seat.id)}
        seats={seats}
        actions={actions}
      />
    );
  }
  if (selection?.kind === 'owner') {
    return (
      <OwnerPanel ownerName={ownerName} ownerLines={ownerLines} seats={seats} actions={actions} />
    );
  }
  return <ChartPanel seatCount={seats.size} consultCount={consultCount} unattached={unattached} />;
};
