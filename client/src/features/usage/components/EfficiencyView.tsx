import type {
  EfficiencyMiss,
  EfficiencyRow,
  EfficiencyView as ViewName,
  UsageEfficiency,
} from '@shared/validation/UsageTabs';
import { efficiencyViews } from '@shared/validation/UsageTabs';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { readFailure, useAgentRows, useEfficiency } from '../api/queries';
import {
  agentInfosOf,
  alarmsOf,
  alarmWhere,
  efficiencyAbout,
  efficiencyNote,
  efficiencyTips,
  expectedMisses,
} from '../logic/efficiency';
import {
  compareLabel,
  figureChange,
  formatMs,
  formatRate,
  formatUsageTokens,
  rangeWords,
  runTime,
} from '../logic/format';
import { useEscape } from '../logic/useEscape';
import { efficiencySpec, missSpec } from './efficiencyTables';
import { EfficiencyPanels } from './EfficiencyPanels';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import { Hint, Section, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Efficiency tab (docs/mockups/usage.html, `tabEfficiency`): how well the user's agents use the
 * cache, the API and their context. Four tiles with their change on the range before, the range and
 * account switches with a Per agent / Per model switch, panels for the model mix, context and where
 * wall time went, the per-agent (or per-model) table, and the cache misses by reason. A row of
 * either table opens everything it holds in the right-hand column, with its expected misses and the
 * unexpected ones in the range. The read is `GET /usage/tabs/efficiency` (shared/validation/UsageTabs.ts).
 */

const viewLabels: Readonly<Record<ViewName, string>> = { agent: 'Per agent', model: 'Per model' };

/** A row of one of the tab's tables, picked for the side panel; the name is kept for a row that leaves the range. */
interface Picked {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

interface Line {
  readonly key: string;
  readonly name: string;
  readonly figure: string;
  readonly more?: string;
}

const Lines = ({ lines }: { readonly lines: ReadonlyArray<Line> }): ReactElement => (
  <div className="grid">
    {lines.map((line) => (
      <div
        key={line.key}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-0.5 border-b border-line py-1.5 text-label"
      >
        <span className="truncate">{line.name}</span>
        <span className="text-right font-mono text-dim tabular-nums">{line.figure}</span>
        {line.more === undefined ? null : (
          <span className="col-span-full text-meta text-faint">{line.more}</span>
        )}
      </div>
    ))}
  </div>
);

/** What a row of the per-agent or per-model table adds to the side panel: its misses. */
const RowMisses = ({
  data,
  row,
  view,
  timeZone,
  now,
}: {
  readonly data: UsageEfficiency;
  readonly row: EfficiencyRow;
  readonly view: ViewName;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const expected = expectedMisses(row);
  const alarms = alarmsOf(view, row, data.alarms);
  return (
    <>
      {expected.length === 0 ? null : (
        <Section title="Expected misses">
          <Lines
            lines={expected.map((one) => ({
              key: one.reason,
              name: one.name,
              figure: String(one.requests),
            }))}
          />
        </Section>
      )}
      <Section title="Unexpected misses">
        {alarms.length === 0 ? (
          <Hint>None in this range.</Hint>
        ) : (
          <Lines
            lines={alarms.map((one, index) => ({
              key: `${one.at}-${index}`,
              name: alarmWhere(one),
              figure: formatUsageTokens(one.tokens),
              more: `${view === 'agent' ? row.name : (one.model ?? 'Unknown model')} · ${runTime(one.at, timeZone, now)}`,
            }))}
          />
        )}
        {data.moreAlarms > 0 ? (
          <Hint>{`The newest ${data.alarms.length} of the range’s unexpected misses are listed; ${data.moreAlarms} older ones are not.`}</Hint>
        ) : null}
      </Section>
    </>
  );
};

const EfficiencyTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageEfficiency;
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
          name: 'Cache hit rate',
          value: rate(tiles.cacheHit.value),
          tip: efficiencyTips.cacheHit,
          change: figureChange(tiles.cacheHit.value, tiles.cacheHit.previous, earlier, 'points'),
        },
        {
          name: 'Unexpected misses',
          value: tiles.misses.value,
          unit: `${formatUsageTokens(tiles.missTokens)} re-written`,
          tip: efficiencyTips.misses,
          change: figureChange(tiles.misses.value, tiles.misses.previous, earlier, 'percent'),
        },
        {
          name: 'Time on the API',
          value: rate(tiles.apiShare.value),
          unit: 'of wall time',
          tip: efficiencyTips.api,
          change: figureChange(tiles.apiShare.value, tiles.apiShare.previous, earlier, 'points'),
        },
        {
          name: 'First token',
          value: tiles.firstTokenMs.value === null ? '·' : formatMs(tiles.firstTokenMs.value),
          unit: 'median',
          tip: efficiencyTips.firstToken,
          change: figureChange(
            tiles.firstTokenMs.value,
            tiles.firstTokenMs.previous,
            earlier,
            'percent',
          ),
        },
      ]}
    />
  );
};

interface SideProps {
  readonly tabName: string;
  readonly rangeWords: string;
  readonly onClose: () => void;
  readonly phone: boolean;
  readonly focusSignal: number;
}

/** The right-hand column: where the figures come from, or what the picked row holds. */
const EfficiencyAside = ({
  data,
  picked,
  rowSpec,
  view,
  timeZone,
  now,
  side,
}: {
  readonly data: UsageEfficiency | undefined;
  readonly picked: Picked | null;
  readonly rowSpec: TabTableSpec<EfficiencyRow>;
  readonly view: ViewName;
  readonly timeZone: string;
  readonly now: number;
  readonly side: SideProps;
}): ReactElement => {
  if (picked === null) {
    return (
      <TabAbout
        about={efficiencyAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === missSpec.id) {
    return (
      <TabSide<EfficiencyMiss>
        spec={missSpec}
        row={data?.misses.find((row) => row.reason === picked.key) ?? null}
        pickedName={picked.name}
        {...side}
      />
    );
  }
  return (
    <TabSide<EfficiencyRow>
      spec={rowSpec}
      row={data?.rows.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) =>
        data === undefined ? null : (
          <RowMisses data={data} row={row} view={view} timeZone={timeZone} now={now} />
        )
      }
      {...side}
    />
  );
};

export const EfficiencyView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  onAccountChange,
}: ViewProps): ReactElement => {
  const { range, set, efficiencyView: view } = address;
  const { failed, accounts, scope } = place;
  const [picked, setPicked] = useState<Picked | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const answer = useEfficiency(view, scope);
  const agents = useAgentRows(scope);
  const { data } = answer;
  const rowSpec = efficiencySpec(
    view,
    agents.data?.lens === 'agents' ? agentInfosOf(agents.data.rows) : null,
  );

  const close = (): void => {
    setFocusSignal(0);
    setPicked(null);
  };
  useEscape(picked !== null, close);
  const pick = (table: string, key: string, name: string): void => {
    const same = picked?.table === table && picked.key === key;
    if (!same) {
      setFocusSignal((count) => count + 1);
    }
    setPicked(same ? null : { table, key, name });
  };

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <EfficiencyTiles data={data} timeZone={timeZone} />}
      <TabToolbar
        range={range}
        onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
        accounts={accounts}
        accountId={scope.accountId}
        onAccountChange={(next) => {
          close();
          onAccountChange(next);
        }}
      >
        <SegmentedControl
          aria-label="Show"
          framed
          value={view}
          onValueChange={(next) => {
            close();
            set({ view: next === 'agent' ? null : next });
          }}
          segments={efficiencyViews.map((one) => ({ value: one, label: viewLabels[one] }))}
        />
      </TabToolbar>
      <p className="m-0 border-b border-line bg-warn-wash px-[18px] py-[9px] text-label leading-normal text-dim shadow-[inset_2px_0_0_var(--color-warn)]">
        {efficiencyNote}
      </p>
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading efficiency" /> : null}
      {data === undefined ? null : (
        <>
          <EfficiencyPanels data={data} />
          <TabTable<EfficiencyRow>
            spec={rowSpec}
            rows={data.rows}
            view={tables.view(rowSpec.id)}
            onView={(change) => tables.setView(rowSpec.id, change)}
            choice={tables.choice(rowSpec.id)}
            onChoice={(choice) => tables.setChoice(rowSpec.id, choice)}
            selectedKey={picked?.table === rowSpec.id ? picked.key : null}
            onSelect={(key) =>
              pick(rowSpec.id, key, data.rows.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
          />
          <TabTable<EfficiencyMiss>
            spec={missSpec}
            rows={data.misses}
            view={tables.view(missSpec.id)}
            onView={(change) => tables.setView(missSpec.id, change)}
            choice={tables.choice(missSpec.id)}
            onChoice={(choice) => tables.setChoice(missSpec.id, choice)}
            selectedKey={picked?.table === missSpec.id ? picked.key : null}
            onSelect={(key) => {
              const miss = data.misses.find((row) => row.reason === key);
              pick(missSpec.id, key, miss === undefined ? key : missSpec.rowName(miss));
            }}
            phone={phone}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <EfficiencyAside
          data={data}
          picked={picked}
          rowSpec={rowSpec}
          view={view}
          timeZone={timeZone}
          now={now}
          side={{
            tabName: 'Efficiency',
            rangeWords: rangeWords[range],
            onClose: close,
            phone,
            focusSignal,
          }}
        />
      </AsideSlot>
    </>
  );
};
