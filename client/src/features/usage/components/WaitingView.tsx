import type { UsageWaiting, WaitingBlock, WaitingRow } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { readFailure, useAgentRows, useWaiting } from '../api/queries';
import { agentInfosOf } from '../logic/agentInfos';
import { compareLabel, figureChange, formatUsageSecs, rangeWords, runTime } from '../logic/format';
import type { Picked } from '../logic/usePickedRow';
import { usePickedRow } from '../logic/usePickedRow';
import {
  actorLabel,
  blockKey,
  cardFigure,
  groupRows,
  moveLabel,
  NO_PLAN_KEY,
  NO_WORKER_KEY,
  waitingAbout,
  waitingTips,
} from '../logic/waiting';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import type { SideContext } from './TabSide';
import { Hint, Lines, Section, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';
import { WaitingPanels } from './WaitingPanels';
import { blockSpec, planSpec, workerSpec } from './waitingTables';

/*
 * The Waiting tab (docs/mockups/usage.html, `tabWaiting`): where cards spend their time, and above
 * all how long they wait on the owner. Four tiles with their change on the range before, the range
 * and account switches, two panels (the longest waits on you now, cards finished per week), the
 * per-worker and per-plan tables (cycle time and the time in each status), and every block in the
 * range, longest first. A row of a table opens everything it holds in the right-hand column: a
 * worker's or plan's cards, a block's card history. The read is `GET /usage/tabs/waiting`
 * (shared/validation/UsageCards.ts).
 */

const WaitingTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageWaiting;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const { longest } = tiles.waitingNow;
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: 'Waiting on you now',
          value: tiles.waitingNow.cards,
          ...(longest === null ? {} : { unit: `longest ${formatUsageSecs(longest.secs)}` }),
          tip: waitingTips.waitingNow,
          change: {
            kind: 'plain',
            text: longest === null ? 'Nothing waits on you' : longest.task.title,
          },
        },
        {
          name: 'Blocked on you',
          value: formatUsageSecs(tiles.blockedOnOwnerSecs.value),
          unit: 'card time',
          tip: waitingTips.blockedOnYou,
          change: figureChange(
            tiles.blockedOnOwnerSecs.value,
            tiles.blockedOnOwnerSecs.previous,
            earlier,
            'percent',
          ),
        },
        {
          name: 'Cycle time',
          value: tiles.cycleSecs.value === null ? '·' : formatUsageSecs(tiles.cycleSecs.value),
          unit: 'median',
          tip: waitingTips.cycle,
          change: figureChange(tiles.cycleSecs.value, tiles.cycleSecs.previous, earlier, 'percent'),
        },
        {
          name: 'Cards finished',
          value: tiles.finished.value,
          tip: waitingTips.finished,
          change: figureChange(tiles.finished.value, tiles.finished.previous, earlier, 'percent'),
        },
      ]}
    />
  );
};

/** A worker's or plan's cards, longest-lived first, as the server lists them. */
const CardList = ({ row }: { readonly row: WaitingRow }): ReactElement => (
  <Section title="Its cards">
    {row.list.length === 0 ? (
      <Hint>No card is listed for it.</Hint>
    ) : (
      <Lines
        lines={row.list.map((card) => ({
          key: String(card.id),
          name: card.title,
          ...cardFigure(card),
        }))}
      />
    )}
    {row.moreCards > 0 ? (
      <Hint>{`The ${row.list.length} longest-lived cards are listed; ${row.moreCards} more are not.`}</Hint>
    ) : null}
  </Section>
);

/** A block's card: every move it made, oldest first, who made it and the note. */
const History = ({
  data,
  block,
  timeZone,
  now,
}: {
  readonly data: UsageWaiting;
  readonly block: WaitingBlock;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const events = data.histories[String(block.task.id)] ?? [];
  return (
    <Section title="The card’s history">
      {events.length === 0 ? (
        <Hint>No history is recorded for the card.</Hint>
      ) : (
        <Lines
          lines={events.map((event, index) => ({
            key: `${event.at}-${index}`,
            name: moveLabel(event),
            figure: actorLabel(event),
            more: `${runTime(event.at, timeZone, now)}${event.note === null ? '' : ` · ${event.note}`}`,
          }))}
        />
      )}
    </Section>
  );
};

/** The right-hand column: where the figures come from, or what the picked row holds. */
const WaitingAside = ({
  data,
  picked,
  workers,
  workerRows,
  plans,
  planRows,
  blocks,
  timeZone,
  now,
  side,
}: {
  readonly data: UsageWaiting | undefined;
  readonly picked: Picked | null;
  /** The rows of the two group tables, with their rows of no worker and no plan. */
  readonly workerRows: ReadonlyArray<WaitingRow>;
  readonly planRows: ReadonlyArray<WaitingRow>;
  readonly workers: TabTableSpec<WaitingRow>;
  readonly plans: TabTableSpec<WaitingRow>;
  readonly blocks: TabTableSpec<WaitingBlock>;
  readonly timeZone: string;
  readonly now: number;
  readonly side: SideContext;
}): ReactElement => {
  if (picked === null) {
    return (
      <TabAbout
        about={waitingAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === blocks.id) {
    return (
      <TabSide<WaitingBlock>
        spec={blocks}
        row={data?.blocks.find((row) => blockKey(row) === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) =>
          data === undefined ? null : (
            <History data={data} block={row} timeZone={timeZone} now={now} />
          )
        }
        {...side}
      />
    );
  }
  const ofWorkers = picked.table === workers.id;
  const spec = ofWorkers ? workers : plans;
  const rows = ofWorkers ? workerRows : planRows;
  return (
    <TabSide<WaitingRow>
      spec={spec}
      row={rows.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) =>
        row.list.length === 0 && row.moreCards === 0 ? null : <CardList row={row} />
      }
      {...side}
    />
  );
};

export const WaitingView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  onAccountChange,
}: ViewProps): ReactElement => {
  const { range, set } = address;
  const clock = { timeZone, now };
  const { failed, accounts, scope } = place;
  const { picked, focusSignal, pick, close } = usePickedRow();
  const answer = useWaiting(scope);
  const agentRows = useAgentRows(scope);
  const { data } = answer;
  const workers = workerSpec(
    agentRows.data?.lens === 'agents' ? agentInfosOf(agentRows.data.rows) : null,
  );
  const blocks = blockSpec(data?.moreBlocks ?? 0);
  const workerRows =
    data === undefined ? [] : groupRows(data.workers, data.noWorker, NO_WORKER_KEY, 'No worker');
  const planRows =
    data === undefined ? [] : groupRows(data.plans, data.noPlan, NO_PLAN_KEY, 'No plan');

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <WaitingTiles data={data} timeZone={timeZone} />}
      <TabToolbar
        range={range}
        onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
        accounts={accounts}
        accountId={scope.accountId}
        onAccountChange={(next) => {
          close();
          onAccountChange(next);
        }}
      />
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading waiting" /> : null}
      {data === undefined ? null : (
        <>
          <WaitingPanels data={data} timeZone={timeZone} />
          <TabTable<WaitingRow>
            spec={workers}
            rows={workerRows}
            view={tables.view(workers.id)}
            onView={(change) => tables.setView(workers.id, change)}
            choice={tables.choice(workers.id)}
            onChoice={(choice) => tables.setChoice(workers.id, choice)}
            selectedKey={picked?.table === workers.id ? picked.key : null}
            onSelect={(key) =>
              pick(workers.id, key, workerRows.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<WaitingRow>
            spec={planSpec}
            rows={planRows}
            view={tables.view(planSpec.id)}
            onView={(change) => tables.setView(planSpec.id, change)}
            choice={tables.choice(planSpec.id)}
            onChoice={(choice) => tables.setChoice(planSpec.id, choice)}
            selectedKey={picked?.table === planSpec.id ? picked.key : null}
            onSelect={(key) =>
              pick(planSpec.id, key, planRows.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<WaitingBlock>
            spec={blocks}
            rows={data.blocks}
            view={tables.view(blocks.id)}
            onView={(change) => tables.setView(blocks.id, change)}
            choice={tables.choice(blocks.id)}
            onChoice={(choice) => tables.setChoice(blocks.id, choice)}
            selectedKey={picked?.table === blocks.id ? picked.key : null}
            onSelect={(key) =>
              pick(
                blocks.id,
                key,
                data.blocks.find((row) => blockKey(row) === key)?.task.title ?? key,
              )
            }
            phone={phone}
            clock={clock}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <WaitingAside
          data={data}
          picked={picked}
          workers={workers}
          workerRows={workerRows}
          plans={planSpec}
          planRows={planRows}
          blocks={blocks}
          timeZone={timeZone}
          now={now}
          side={{
            tabName: 'Waiting',
            rangeWords: rangeWords[range],
            onClose: close,
            phone,
            focusSignal,
            clock,
          }}
        />
      </AsideSlot>
    </>
  );
};
