import type { UsageEfficiency } from '@shared/validation/UsageTabs';
import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { contextBandLabels, efficiencyTips, wallSlices } from '../logic/efficiency';
import { formatUsageSecs, formatUsageTokens } from '../logic/format';
import { Panel, PanelGrid, PanelRow } from './Panels';

/*
 * The three panels over the Efficiency tables (docs/mockups/usage.html, `.panels`): the model mix by
 * tokens, how full sessions' context was when they last ran, and where wall time went. Each is a
 * stacked bar or a list of rows, a label on the left and a figure on the right.
 */

/** The colours of the models and of the three parts of wall time (written out for the stylesheet). */
const modelColours: Readonly<Record<string, string>> = {
  opus: 'bg-acc',
  sonnet: 'bg-ok',
  haiku: 'bg-warn',
  fable: 'bg-series-6',
};

const wallColours = { api: 'bg-acc', tools: 'bg-ok', other: 'bg-faint' } as const;

const Bar = ({
  label,
  parts,
}: {
  readonly label: string;
  readonly parts: ReadonlyArray<{
    readonly key: string;
    readonly share: number;
    readonly colour: string;
  }>;
}): ReactElement => (
  <div
    role="img"
    aria-label={label}
    className="flex h-2.5 overflow-hidden rounded-[1px] bg-surface-2"
  >
    {parts.map((part) => (
      <i
        key={part.key}
        className={cx('block h-full', part.colour)}
        style={{ width: `${(part.share * 100).toFixed(2)}%` }}
      />
    ))}
  </div>
);

const Nothing = (): ReactElement => (
  <p className="m-0 text-label leading-normal text-dim">Nothing ran in this range.</p>
);

const percent = (share: number): string => `${Math.round(share * 100)}%`;

export const EfficiencyPanels = ({ data }: { readonly data: UsageEfficiency }): ReactElement => {
  const slices = wallSlices(data.time);
  return (
    <PanelGrid>
      <Panel title="Model mix, tokens">
        {data.modelMix.length === 0 ? (
          <Nothing />
        ) : (
          <>
            <Bar
              label="Tokens by model"
              parts={data.modelMix.map((one) => ({
                key: one.model,
                share: one.share,
                colour: modelColours[one.model] ?? 'bg-faint',
              }))}
            />
            <div>
              {data.modelMix.map((one) => (
                <PanelRow
                  key={one.model}
                  label={one.model}
                  swatch={modelColours[one.model] ?? 'bg-faint'}
                  figure={`${formatUsageTokens(one.tokens)} · ${percent(one.share)}`}
                />
              ))}
            </div>
          </>
        )}
      </Panel>
      <Panel title="Context at the end of a session" tip={efficiencyTips.context}>
        <div>
          {data.contextBands.map((one) => (
            <PanelRow
              key={one.band}
              label={contextBandLabels[one.band]}
              figure={`${one.runs} session${one.runs === 1 ? '' : 's'}`}
            />
          ))}
        </div>
      </Panel>
      <Panel title="Where wall time went" tip={efficiencyTips.wall}>
        {slices.length === 0 ? (
          <Nothing />
        ) : (
          <>
            <Bar
              label="Wall time: on the API, in tools, other waiting"
              parts={slices.map((one) => ({
                key: one.part,
                share: one.share,
                colour: wallColours[one.part],
              }))}
            />
            <div>
              {slices.map((one) => (
                <PanelRow
                  key={one.part}
                  label={one.label}
                  swatch={wallColours[one.part]}
                  figure={`${formatUsageSecs(one.secs)} · ${percent(one.share)}`}
                />
              ))}
            </div>
          </>
        )}
      </Panel>
    </PanelGrid>
  );
};
