import type { UsageBashRow, UsageToolRow, UsageTools } from '@shared/validation/UsageTools';
import type { ReactElement } from 'react';

import { readFailure, useTools } from '../api/queries';
import {
  compareLabel,
  figureChange,
  formatCount,
  formatRate,
  formatTd,
  formatUsageSecs,
  rangeWords,
} from '../logic/format';
import type { TestRow } from '../logic/tools';
import { shortToolName, testRows, toolsAbout, toolsTips } from '../logic/tools';
import { usePickedRow } from '../logic/usePickedRow';
import { tableState } from '../logic/useTableViews';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import { Hint, TabAbout, TabSide } from './TabSide';
import type { SideContext } from './TabSide';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { bashSpec, testSpec, toolSpec } from './toolsTables';
import { BashExtras, TestExtras, ToolExtras } from './ToolsPanels';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Tools tab (docs/mockups/usage.html, `tabToolCalls`): where the agents' time outside the API
 * goes. Four tiles with their change on the range before (tool calls, time in tools, the slowest
 * tool, error rate), the range and account switches, the test runs of each project, every tool, and
 * the Bash commands by group. A row of a table opens everything it holds in the right-hand column:
 * a project's test commands, slowest runs and test time per bucket, a tool's slowest calls and its
 * time per agent, a command group's newest calls. The read is `GET /usage/tabs/tools`
 * (shared/validation/UsageTools.ts).
 */

const ToolsTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageTools;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const { slowest } = tiles;
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: 'Tool calls',
          value: formatCount(tiles.calls.value),
          tip: toolsTips.calls,
          change: figureChange(tiles.calls.value, tiles.calls.previous, earlier, 'percent'),
        },
        {
          name: 'Time in tools',
          value: tiles.calls.value === 0 ? '·' : formatUsageSecs(tiles.toolMs.value / 1000),
          ...(tiles.wallMs > 0
            ? { unit: `${formatRate(tiles.toolMs.value / tiles.wallMs)} of wall time` }
            : {}),
          tip: toolsTips.toolMs,
          change: figureChange(tiles.toolMs.value, tiles.toolMs.previous, earlier, 'percent'),
        },
        {
          name: 'Slowest tool',
          value: slowest === null ? '·' : shortToolName(slowest.name),
          ...(slowest === null ? {} : { unit: `p95 ${formatTd(slowest.p95Ms)}` }),
          tip: toolsTips.slowest,
          change: {
            kind: 'plain',
            text:
              slowest === null ? 'No tool with 5 calls yet' : `${formatCount(slowest.calls)} calls`,
          },
        },
        {
          name: 'Error rate',
          value: tiles.errorRate.value === null ? '·' : formatRate(tiles.errorRate.value),
          tip: toolsTips.errorRate,
          change: figureChange(tiles.errorRate.value, tiles.errorRate.previous, earlier, 'points'),
        },
      ]}
    />
  );
};

/** The right-hand column: where the figures come from, or what the picked row holds. */
const ToolsAside = ({
  data,
  picked,
  tests,
  testTable,
  side,
  timeZone,
  now,
}: {
  readonly data: UsageTools | undefined;
  readonly picked: ReturnType<typeof usePickedRow>['picked'];
  readonly tests: ReadonlyArray<TestRow>;
  readonly testTable: ReturnType<typeof testSpec> | undefined;
  readonly side: SideContext;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  if (picked === null || data === undefined || testTable === undefined) {
    return (
      <TabAbout
        about={toolsAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === toolSpec.id) {
    return (
      <TabSide<UsageToolRow>
        spec={toolSpec}
        row={data.tools.find((row) => row.name === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) => <ToolExtras row={row} timeZone={timeZone} now={now} />}
        {...side}
      />
    );
  }
  if (picked.table === bashSpec.id) {
    return (
      <TabSide<UsageBashRow>
        spec={bashSpec}
        row={data.bash.find((row) => row.group === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) => <BashExtras row={row} timeZone={timeZone} now={now} />}
        {...side}
      />
    );
  }
  return (
    <TabSide<TestRow>
      spec={testTable}
      row={tests.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) => <TestExtras row={row} data={data} timeZone={timeZone} now={now} />}
      {...side}
    />
  );
};

export const ToolsView = ({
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
  const answer = useTools(scope);
  const { data } = answer;
  const tests = data === undefined ? [] : testRows(data);
  const testTable = data === undefined ? undefined : testSpec(data, timeZone);

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <ToolsTiles data={data} timeZone={timeZone} />}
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
      {data === undefined && answer.error === null ? <Loading label="Loading tools" /> : null}
      {data === undefined || testTable === undefined ? null : (
        <>
          <TabTable<TestRow>
            spec={testTable}
            rows={tests}
            {...tableState(tables, picked, testTable.id)}
            onSelect={(key) =>
              pick(testTable.id, key, tests.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<UsageToolRow>
            spec={toolSpec}
            rows={data.tools}
            {...tableState(tables, picked, toolSpec.id)}
            onSelect={(key) => pick(toolSpec.id, key, key)}
            phone={phone}
            clock={clock}
          />
          <TabTable<UsageBashRow>
            spec={bashSpec}
            rows={data.bash}
            {...tableState(tables, picked, bashSpec.id)}
            onSelect={(key) => pick(bashSpec.id, key, key)}
            phone={phone}
            clock={clock}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <ToolsAside
          data={data}
          picked={picked}
          tests={tests}
          testTable={testTable}
          timeZone={timeZone}
          now={now}
          side={{
            tabName: 'Tools',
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
