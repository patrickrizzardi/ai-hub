import type { PickerPanel, UsagePicker } from '@shared/validation/UsagePicker';
import type { ReactElement } from 'react';

import {
  formatCount,
  formatMs,
  formatRate,
  formatTokensTenths,
  formatUsageTokens,
  formatUsd,
  rangeLabels,
} from '../logic/format';
import type { HaikuPurposeWord } from '../logic/haikuPurpose';
import type { PickerAgentRow, RuleRow } from '../logic/rules';
import {
  alwaysWords,
  capMarkers,
  carriedByWords,
  FOCUSABLE_BUCKETS,
  neverPickedWords,
  pickerColumns,
  pickerLegend,
  rulesOfIds,
} from '../logic/rules';
import { BarChart, Legend } from './BarChart';
import { Panel, PanelGrid } from './Panels';
import type { Fact } from './TabSide';
import { Facts, Hint, Lines, Section } from './TabSide';

/*
 * The panels of the Rules and picker tab (docs/mockups/usage.html, `tabRules`): the picker's figures
 * beside its calls per day with the cap changes marked, the two lists under the rule table (relevance
 * rules never picked, ALWAYS rules by the tokens they add), and what a row of either table holds
 * beneath its figures in the right-hand column.
 */

/** The picker panel's labelled figures: the calls and their outcomes, each cap, latency, tokens, picks and dollars. */
const panelFacts = (panel: PickerPanel, purpose: HaikuPurposeWord): Array<Fact> => {
  const { tokens, tokensPerAnswered: per } = panel;
  // a naming call is a few thousand tokens, so its figures keep a tenth of a thousand
  const formatTokens = purpose === 'naming' ? formatTokensTenths : formatUsageTokens;
  const kinds = [
    ['Input tokens', 'input'],
    ['Cache write tokens', 'cacheWrite'],
    ['Cache read tokens', 'cacheRead'],
    ['Output tokens', 'output'],
  ] as const;
  return [
    { key: 'calls', label: 'Calls', value: formatCount(panel.calls) },
    { key: 'answered', label: 'Answered', value: formatCount(panel.answered) },
    { key: 'timedOut', label: 'Timed out', value: formatCount(panel.timedOut) },
    { key: 'errored', label: 'Errored', value: formatCount(panel.errored) },
    ...panel.caps.map((cap) => ({
      key: `cap-${cap.timeoutMs}`,
      label: `Timed out at the ${formatMs(cap.timeoutMs)} cap`,
      value: `${formatRate(cap.timeoutRate)} of ${formatCount(cap.calls)}`,
    })),
    {
      key: 'latency',
      label: 'Latency, average and p95',
      value:
        panel.latencyMs.average === null || panel.latencyMs.p95 === null
          ? '·'
          : `${formatMs(panel.latencyMs.average)} · ${formatMs(panel.latencyMs.p95)}`,
    },
    {
      key: 'perAnswered',
      label: 'Tokens per answered call',
      value: per === null ? '·' : formatTokens(per.total),
    },
    { key: 'tokens', label: 'Tokens, every call', value: formatTokens(tokens.total) },
    ...kinds.map(([label, kind]) => ({
      key: `kind-${kind}`,
      label,
      tip: 'Per answered call, then added up over every call',
      value: `${per === null ? '·' : formatTokens(per[kind])} · ${formatTokens(tokens[kind])}`,
    })),
    // a naming call is offered no rules
    ...(purpose === 'naming'
      ? []
      : [
          {
            key: 'picked',
            label: 'Offered rules picked',
            tip: 'Rules picked over rules offered, across every answered call',
            value:
              panel.offered.rate === null
                ? '·'
                : `${formatRate(panel.offered.rate)} (${formatCount(panel.offered.picked)} of ${formatCount(panel.offered.offered)})`,
          },
        ]),
    {
      key: 'usd',
      label: 'Estimated dollars',
      tip: 'The SDK’s estimate from a price table bundled with it, not a bill',
      muted: true,
      value: panel.estimatedUsd === null ? '·' : formatUsd(panel.estimatedUsd),
    },
  ];
};

/**
 * The figures of the Haiku calls shown (the picker's, or session naming's, which has no rules
 * offered) and their calls per bucket, with a marker where the cap changed.
 */
export const PickerPanels = ({
  data,
  timeZone,
  purpose = 'picker',
}: {
  readonly data: UsagePicker;
  readonly timeZone: string;
  readonly purpose?: HaikuPurposeWord;
}): ReactElement => {
  const rangeName = rangeLabels[data.range.name].toLowerCase();
  const columns = pickerColumns(data, timeZone);
  return (
    <PanelGrid>
      <Panel title={`${purpose === 'naming' ? 'Session naming' : 'The picker'}, ${rangeName}`}>
        <Facts facts={panelFacts(data.panel, purpose)} />
        <Hint>
          Tokens by kind read per answered call, then in all. Dollars are the SDK’s estimate from a
          price table bundled with it, not a bill; tokens are the hard numbers.
        </Hint>
      </Panel>
      <Panel title={`Calls per ${data.size}`} wide>
        <Legend entries={pickerLegend} />
        <BarChart
          label={`${purpose === 'naming' ? 'Naming' : 'Picker'} calls per ${data.size}: answered, timed out and errored`}
          focusable={columns.length <= FOCUSABLE_BUCKETS}
          format={(value) => String(Math.round(value))}
          columns={columns}
          markers={capMarkers(data.capChanges, columns.length)}
        />
      </Panel>
    </PanelGrid>
  );
};

/** The two lists under the rule table. */
export const RuleLists = ({
  data,
  rules,
}: {
  readonly data: UsagePicker;
  readonly rules: ReadonlyArray<RuleRow>;
}): ReactElement => {
  const never = rulesOfIds(rules, data.neverPicked);
  const always = rulesOfIds(rules, data.alwaysByTokens);
  const rangeName = rangeLabels[data.range.name].toLowerCase();
  return (
    <PanelGrid>
      <Panel title={`Never picked, ${rangeName}`}>
        {never.length === 0 ? (
          <Hint>
            {rules.some((rule) => rule.trigger === 'RELEVANCE')
              ? 'Every relevance rule was picked at least once.'
              : 'There is no relevance rule.'}
          </Hint>
        ) : (
          <Lines
            lines={never.map((rule) => ({
              key: rule.key,
              name: rule.name,
              figure: rule.tokens === null ? '·' : formatCount(rule.tokens),
              more: neverPickedWords(rule),
            }))}
          />
        )}
      </Panel>
      <Panel title="Always in the prompt">
        {always.length === 0 ? (
          <Hint>There is no rule that is always in the prompt.</Hint>
        ) : (
          <Lines
            lines={always.map((rule) => ({
              key: rule.key,
              name: rule.name,
              figure: rule.tokensAdded === null ? '·' : formatUsageTokens(rule.tokensAdded),
              more: alwaysWords(rule),
            }))}
          />
        )}
      </Panel>
    </PanelGrid>
  );
};

/** An agent's relevance rules, most picked first, as the server lists them. */
export const AgentExtras = ({ row }: { readonly row: PickerAgentRow }): ReactElement => (
  <Section title="Its relevance rules, most picked first">
    {row.relevanceRules.length === 0 ? (
      <Hint>
        {row.id === null
          ? 'These calls were made by agents that have since been deleted.'
          : 'It carries no relevance rule.'}
      </Hint>
    ) : (
      <Lines
        lines={row.relevanceRules.map((rule) => ({
          key: String(rule.ruleId),
          name: rule.name,
          figure: formatCount(rule.picked),
        }))}
      />
    )}
  </Section>
);

/** Who carries a rule (or, for a glob rule, the patterns it fires on) and the agents it was injected into. */
export const RuleExtras = ({ row }: { readonly row: RuleRow }): ReactElement => (
  <>
    <Section title={row.trigger === 'GLOB' ? 'Fires on' : 'Carried by'}>
      {row.trigger === 'GLOB' ? (
        <Lines lines={row.globs.map((glob) => ({ key: glob, name: glob, mono: true }))} />
      ) : null}
      <Hint>
        {row.trigger === 'GLOB' && row.carriedBy.length > 0 ? 'For ' : ''}
        {carriedByWords(row)}
      </Hint>
    </Section>
    {row.injectedInto.length === 0 ? null : (
      <Section title="Injected into, by agent">
        <Lines
          lines={row.injectedInto.map((into) => ({
            key: String(into.agentId ?? 'none'),
            name: into.name ?? 'No agent',
            figure: formatCount(into.sessions),
          }))}
        />
      </Section>
    )}
  </>
);
