import type { UsagePicker } from '@shared/validation/UsagePicker';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import type { ApiError } from '../../library/api/http';
import { useAgents } from '../../library/api/queries';
import { agentInfosOfLibrary } from '../logic/agentInfos';
import { rangeWords } from '../logic/format';
import type { PickerAgentRow, RuleRow } from '../logic/rules';
import { agentRows, ruleRows, rulesAbout } from '../logic/rules';
import { usePickedRow } from '../logic/usePickedRow';
import { tableState } from '../logic/useTableViews';
import type { ViewProps } from './pageParts';
import { TabStatus } from './pageParts';
import { AgentExtras, PickerPanels, RuleExtras, RuleLists } from './RulesPanels';
import { pickerAgentSpec, ruleSpec } from './rulesTables';
import type { SideContext } from './TabSide';
import { Hint, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { RulesScope, RulesTiles, RulesToolbar } from './RulesFigures';
import { AsideSlot } from './UsageFrame';

/*
 * The Rules and picker tab with Relevance picker chosen (docs/mockups/usage.html, `tabRules`): how the relevance picker is doing
 * and what each rule costs and earns. A line saying the tab covers both accounts, four tiles with
 * their change on the range before (picker calls, timed out, latency, picks per call), the range
 * switch and the account switch dimmed, the picker's figures beside its calls per day with the cap
 * changes marked, the picker's calls per agent, every rule with what it costs and earns, and two
 * lists (relevance rules never picked, ALWAYS rules by the tokens they add). A row of either table
 * opens everything it holds in the right-hand column. The figures are the user's own: the read is
 * `GET /usage/tabs/rules` (shared/validation/UsagePicker.ts) and names no account.
 */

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

/** The relevance picker's half of the tab: `answer` is its read, which the tab shares with the switch's counts. */
export const PickerView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  answer,
}: ViewProps & {
  readonly answer: UseQueryResult<UsagePicker, ApiError | Error>;
}): ReactElement => {
  const { range } = address;
  const clock = { timeZone, now };
  const { picked, focusSignal, pick, close } = usePickedRow();
  const library = useAgents();
  const { data } = answer;
  const infos = library.data === undefined ? null : agentInfosOfLibrary(library.data);
  const agents = data === undefined ? [] : agentRows(data);
  const rules = data === undefined ? [] : ruleRows(data);
  const agentTable = pickerAgentSpec(infos);
  const ruleTable = data === undefined ? undefined : ruleSpec(data);

  return (
    <>
      <RulesScope
        data={data}
        timeZone={timeZone}
        about="Picker calls and rule injections belong to you, not to one Claude account."
      />
      {data === undefined ? null : <RulesTiles purpose="picker" data={data} timeZone={timeZone} />}
      <RulesToolbar address={address} place={place} />
      <TabStatus what="rules" place={place} answer={answer} />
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
