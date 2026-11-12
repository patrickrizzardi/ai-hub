import type { UsagePicker } from '@shared/validation/UsagePicker';
import type { ReactElement } from 'react';

import { useAgents } from '../../library/api/queries';
import { readFailure, useRules } from '../api/queries';
import { agentInfosOfLibrary } from '../logic/agentInfos';
import {
  compareLabel,
  figureChange,
  formatCount,
  formatMs,
  formatRate,
  rangeWords,
} from '../logic/format';
import type { PickerAgentRow, RuleRow } from '../logic/rules';
import {
  agentRows,
  capRates,
  rangeStatement,
  ruleRows,
  rulesAbout,
  rulesTips,
} from '../logic/rules';
import { usePickedRow } from '../logic/usePickedRow';
import { tableState } from '../logic/useTableViews';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import { AgentExtras, PickerPanels, RuleExtras, RuleLists } from './RulesPanels';
import { pickerAgentSpec, ruleSpec } from './rulesTables';
import type { SideContext } from './TabSide';
import { Hint, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Rules and picker tab (docs/mockups/usage.html, `tabRules`): how the relevance picker is doing
 * and what each rule costs and earns. A line saying the tab covers both accounts, four tiles with
 * their change on the range before (picker calls, timed out, latency, picks per call), the range
 * switch and the account switch dimmed, the picker's figures beside its calls per day with the cap
 * changes marked, the picker's calls per agent, every rule with what it costs and earns, and two
 * lists (relevance rules never picked, ALWAYS rules by the tokens they add). A row of either table
 * opens everything it holds in the right-hand column. The figures are the user's own: the read is
 * `GET /usage/tabs/rules` (shared/validation/UsagePicker.ts) and names no account.
 */

const RulesTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsagePicker;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const { average, p95 } = tiles.latencyMs;
  const { timedOut, picksPerCall, pickedNone } = tiles;
  const { answeredShare } = tiles.calls;
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: 'Picker calls',
          value: formatCount(tiles.calls.value),
          ...(answeredShare.value === null
            ? {}
            : { unit: `${Math.round(answeredShare.value * 100)}% answered` }),
          tip: rulesTips.calls,
          change: figureChange(tiles.calls.value, tiles.calls.previous, earlier, 'percent'),
        },
        {
          name: 'Timed out',
          value: timedOut.value === null ? '·' : formatRate(timedOut.value),
          tip: rulesTips.timedOut,
          change:
            timedOut.caps.length > 1
              ? { kind: 'plain', text: capRates(timedOut.caps) }
              : figureChange(timedOut.value, timedOut.previous, earlier, 'points'),
        },
        {
          name: 'Latency',
          value: average.value === null ? '·' : formatMs(average.value),
          ...(p95.value === null ? {} : { unit: `p95 ${formatMs(p95.value)}` }),
          tip: rulesTips.latency,
          change: figureChange(average.value, average.previous, earlier, 'percent'),
        },
        {
          name: 'Picks per call',
          value: picksPerCall.value === null ? '·' : picksPerCall.value.toFixed(2),
          ...(pickedNone.value === null
            ? {}
            : { unit: `${formatRate(pickedNone.value)} pick none` }),
          tip: rulesTips.picks,
          change: figureChange(picksPerCall.value, picksPerCall.previous, earlier, 'percent'),
        },
      ]}
    />
  );
};

/** The line that opens the tab: it covers both accounts, and what its range is. */
const Scope = ({
  data,
  timeZone,
}: {
  readonly data: UsagePicker | undefined;
  readonly timeZone: string;
}): ReactElement => (
  <p className="m-0 border-b border-line px-[18px] py-[9px] text-label leading-[1.4] text-dim max-[700px]:px-3.5">
    <b className="font-medium text-fg">Covers both accounts.</b> Picker calls and rule injections
    belong to you, not to one Claude account. Weeks run from Monday 00:00.
    {data === undefined ? null : ` ${rangeStatement(data.range, timeZone)}`}
  </p>
);

/** The right-hand column: where the figures come from, or what the picked row holds. */
const RulesAside = ({
  picked,
  agents,
  agentSpec,
  rules,
  ruleTable,
  side,
}: {
  readonly picked: ReturnType<typeof usePickedRow>['picked'];
  readonly agents: ReadonlyArray<PickerAgentRow>;
  readonly agentSpec: TabTableSpec<PickerAgentRow>;
  readonly rules: ReadonlyArray<RuleRow>;
  readonly ruleTable: TabTableSpec<RuleRow> | undefined;
  readonly side: SideContext;
}): ReactElement => {
  if (picked === null || ruleTable === undefined) {
    return (
      <TabAbout
        about={rulesAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === ruleTable.id) {
    return (
      <TabSide<RuleRow>
        spec={ruleTable}
        row={rules.find((row) => row.key === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) => <RuleExtras row={row} />}
        {...side}
      />
    );
  }
  return (
    <TabSide<PickerAgentRow>
      spec={agentSpec}
      row={agents.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) => <AgentExtras row={row} />}
      {...side}
    />
  );
};

export const RulesView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
}: ViewProps): ReactElement => {
  const { range, set } = address;
  const clock = { timeZone, now };
  const { failed, accounts, scope } = place;
  const { picked, focusSignal, pick, close } = usePickedRow();
  const answer = useRules(range, timeZone);
  const library = useAgents();
  const { data } = answer;
  const infos = library.data === undefined ? null : agentInfosOfLibrary(library.data);
  const agents = data === undefined ? [] : agentRows(data);
  const rules = data === undefined ? [] : ruleRows(data);
  const agentTable = pickerAgentSpec(infos);
  const ruleTable = data === undefined ? undefined : ruleSpec(data);

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      <Scope data={data} timeZone={timeZone} />
      {data === undefined ? null : <RulesTiles data={data} timeZone={timeZone} />}
      <TabToolbar
        range={range}
        onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
        accounts={accounts}
        accountId={scope.accountId}
        // dimmed and choosing nothing: these figures belong to the user, not to an account
        onAccountChange={() => undefined}
        accountOff
      />
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading rules" /> : null}
      {data === undefined || ruleTable === undefined ? null : (
        <>
          <PickerPanels data={data} timeZone={timeZone} />
          <TabTable<PickerAgentRow>
            spec={agentTable}
            rows={agents}
            {...tableState(tables, picked, agentTable.id)}
            onSelect={(key) =>
              pick(agentTable.id, key, agents.find((row) => row.key === key)?.label ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<RuleRow>
            spec={ruleTable}
            rows={rules}
            {...tableState(tables, picked, ruleTable.id)}
            onSelect={(key) =>
              pick(ruleTable.id, key, rules.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <RuleLists data={data} rules={rules} />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <RulesAside
          picked={picked}
          agents={agents}
          agentSpec={agentTable}
          rules={rules}
          ruleTable={ruleTable}
          side={{
            tabName: 'Rules and picker',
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
