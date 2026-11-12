import type {
  ReliabilityErrorKind,
  ReliabilityRow,
  ReliabilityRun,
  ReliabilityTerminal,
  UsageReliability,
} from '@shared/validation/UsageTabs';
import type { ReactElement } from 'react';

import { readFailure, useAgentRows, useReliability } from '../api/queries';
import { agentInfosOf } from '../logic/agentInfos';
import {
  compareLabel,
  figureChange,
  formatRate,
  formatUsageSecs,
  rangeWords,
  runTime,
} from '../logic/format';
import { placeWhere } from '../logic/places';
import {
  reliabilityAbout,
  reliabilityNote,
  reliabilityRows,
  reliabilityTips,
  runsOfAgent,
  runsOfKind,
  unfinishedCount,
} from '../logic/reliability';
import type { Picked } from '../logic/usePickedRow';
import { usePickedRow } from '../logic/usePickedRow';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import { agentSpec, kindSpec, terminalSpec } from './reliabilityTables';
import type { SideContext } from './TabSide';
import { Hint, Lines, Section, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Reliability tab (docs/mockups/usage.html, `tabReliability`): where runs end badly. Four tiles
 * with their change on the range before, the range and account switches, a note on stopped runs,
 * the per-agent table (runs by outcome, error and stop rates, run time, main error kind), the error
 * kinds and the terminal reasons. A row of any table opens everything it holds in the right-hand
 * column; an agent's and an error kind's also list their runs that did not finish. The read is
 * `GET /usage/tabs/reliability` (shared/validation/UsageTabs.ts); a run belongs to the range it
 * started in.
 */

const ReliabilityTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageReliability;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const rate = (value: number | null): string => (value === null ? '·' : formatRate(value));
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: 'Runs ended',
          value: tiles.ended.value,
          ...(tiles.running > 0 ? { unit: `${tiles.running} running` } : {}),
          tip: 'Runs that started in this range and have ended; runs still open are not counted',
          change: figureChange(tiles.ended.value, tiles.ended.previous, earlier, 'percent'),
        },
        {
          name: 'Error rate',
          value: rate(tiles.errorRate.value),
          tip: reliabilityTips.errorRate,
          change: figureChange(tiles.errorRate.value, tiles.errorRate.previous, earlier, 'points'),
        },
        {
          name: 'Stop rate',
          value: rate(tiles.stopRate.value),
          tip: reliabilityTips.stopRate,
          change: figureChange(tiles.stopRate.value, tiles.stopRate.previous, earlier, 'points'),
        },
        {
          name: 'Run time',
          value: tiles.runSecsP95.value === null ? '·' : formatUsageSecs(tiles.runSecsP95.value),
          unit: '95th percentile',
          tip: reliabilityTips.runTime,
          change: figureChange(
            tiles.runSecsP95.value,
            tiles.runSecsP95.previous,
            earlier,
            'percent',
          ),
        },
      ]}
    />
  );
};

/** The runs that did not finish, each with where it ran, how it ended and when; the newest the server lists. */
const RunLines = ({
  runs,
  data,
  timeZone,
  now,
  withAgent,
}: {
  readonly runs: ReadonlyArray<ReliabilityRun>;
  readonly data: UsageReliability;
  readonly timeZone: string;
  readonly now: number;
  /** Name each run's agent (a list that is not one agent's). */
  readonly withAgent: boolean;
}): ReactElement => {
  const agentName = (run: ReliabilityRun): string =>
    run.agentId === null
      ? 'No agent'
      : (data.rows.find((row) => row.key === String(run.agentId))?.name ?? `Agent ${run.agentId}`);
  return (
    <Lines
      lines={runs.map((run, index) => {
        const meaning = data.errorKinds.find((kind) => kind.kind === run.errorKind)?.meaning;
        const why =
          run.errorKind === null
            ? ''
            : ` · ${run.errorKind}: ${run.error ?? meaning ?? 'no detail recorded'}`;
        return {
          key: `${run.startedAt}-${index}`,
          name: placeWhere(run.place),
          figure: withAgent ? agentName(run) : run.outcome,
          more: `${withAgent ? `${run.outcome} · ` : ''}${runTime(run.startedAt, timeZone, now)}${why}`,
        };
      })}
    />
  );
};

const Truncated = ({ data }: { readonly data: UsageReliability }): ReactElement | null =>
  data.moreUnfinished > 0 ? (
    <Hint>{`The newest ${data.unfinished.length} runs that did not finish are listed; ${data.moreUnfinished} older ones are not.`}</Hint>
  ) : null;

/** The right-hand column: where the figures come from, or what the picked row holds. */
const ReliabilityAside = ({
  data,
  picked,
  rowSpec,
  timeZone,
  now,
  side,
}: {
  readonly data: UsageReliability | undefined;
  readonly picked: Picked | null;
  readonly rowSpec: TabTableSpec<ReliabilityRow>;
  readonly timeZone: string;
  readonly now: number;
  readonly side: SideContext;
}): ReactElement => {
  if (picked === null) {
    return (
      <TabAbout
        about={reliabilityAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === kindSpec.id) {
    return (
      <TabSide<ReliabilityErrorKind>
        spec={kindSpec}
        row={data?.errorKinds.find((row) => kindSpec.rowKey(row) === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) =>
          data === undefined ? null : (
            <Section title="Its runs, newest first">
              <RunLines
                runs={runsOfKind(data.unfinished, row.kind)}
                data={data}
                timeZone={timeZone}
                now={now}
                withAgent
              />
              <Truncated data={data} />
            </Section>
          )
        }
        {...side}
      />
    );
  }
  if (picked.table === terminalSpec.id) {
    return (
      <TabSide<ReliabilityTerminal>
        spec={terminalSpec}
        row={data?.terminalReasons.find((row) => terminalSpec.rowKey(row) === picked.key) ?? null}
        pickedName={picked.name}
        {...side}
      />
    );
  }
  const rows = data === undefined ? [] : reliabilityRows(data);
  return (
    <TabSide<ReliabilityRow>
      spec={rowSpec}
      row={rows.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) =>
        data === undefined ? null : (
          <Section title="Runs that did not finish">
            {unfinishedCount(row) === 0 ? (
              <Hint>Every run in this range finished.</Hint>
            ) : (
              <>
                <RunLines
                  runs={runsOfAgent(data.unfinished, row.key)}
                  data={data}
                  timeZone={timeZone}
                  now={now}
                  withAgent={false}
                />
                <Truncated data={data} />
              </>
            )}
          </Section>
        )
      }
      {...side}
    />
  );
};

export const ReliabilityView = ({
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
  const answer = useReliability(scope);
  const agentRows = useAgentRows(scope);
  const { data } = answer;
  const agents = agentSpec(
    agentRows.data?.lens === 'agents' ? agentInfosOf(agentRows.data.rows) : null,
  );
  const rows = data === undefined ? [] : reliabilityRows(data);

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <ReliabilityTiles data={data} timeZone={timeZone} />}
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
      <p className="m-0 border-b border-line bg-warn-wash px-[18px] py-[9px] text-label leading-normal text-dim shadow-[inset_2px_0_0_var(--color-warn)]">
        {reliabilityNote}
      </p>
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading reliability" /> : null}
      {data === undefined ? null : (
        <>
          <TabTable<ReliabilityRow>
            spec={agents}
            rows={rows}
            view={tables.view(agents.id)}
            onView={(change) => tables.setView(agents.id, change)}
            choice={tables.choice(agents.id)}
            onChoice={(choice) => tables.setChoice(agents.id, choice)}
            selectedKey={picked?.table === agents.id ? picked.key : null}
            onSelect={(key) =>
              pick(agents.id, key, rows.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<ReliabilityErrorKind>
            spec={kindSpec}
            rows={data.errorKinds}
            view={tables.view(kindSpec.id)}
            onView={(change) => tables.setView(kindSpec.id, change)}
            choice={tables.choice(kindSpec.id)}
            onChoice={(choice) => tables.setChoice(kindSpec.id, choice)}
            selectedKey={picked?.table === kindSpec.id ? picked.key : null}
            onSelect={(key) => {
              const kind = data.errorKinds.find((row) => kindSpec.rowKey(row) === key);
              pick(kindSpec.id, key, kind === undefined ? key : kindSpec.rowName(kind));
            }}
            phone={phone}
            clock={clock}
          />
          <TabTable<ReliabilityTerminal>
            spec={terminalSpec}
            rows={data.terminalReasons}
            view={tables.view(terminalSpec.id)}
            onView={(change) => tables.setView(terminalSpec.id, change)}
            choice={tables.choice(terminalSpec.id)}
            onChoice={(choice) => tables.setChoice(terminalSpec.id, choice)}
            selectedKey={picked?.table === terminalSpec.id ? picked.key : null}
            onSelect={(key) => {
              const reason = data.terminalReasons.find((row) => terminalSpec.rowKey(row) === key);
              pick(terminalSpec.id, key, reason === undefined ? key : terminalSpec.rowName(reason));
            }}
            phone={phone}
            clock={clock}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <ReliabilityAside
          data={data}
          picked={picked}
          rowSpec={agents}
          timeZone={timeZone}
          now={now}
          side={{
            tabName: 'Reliability',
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
