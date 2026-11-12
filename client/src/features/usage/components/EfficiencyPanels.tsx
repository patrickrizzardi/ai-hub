import type { UsageEfficiency } from '@shared/validation/UsageTabs';
import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { contextBandLabels, efficiencyTips, wallSlices } from '../logic/efficiency';
import { formatUsageSecs, formatUsageTokens } from '../logic/format';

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

const Panel = ({
  title,
  tip,
  children,
}: {
  readonly title: string;
  readonly tip?: string;
  readonly children: ReactNode;
}): ReactElement => {
  const heading = (
    <h3
      className="m-0 w-fit text-ui leading-[1.2] font-medium text-dim"
      {...(tip === undefined ? {} : { tabIndex: 0 })}
    >
      {title}
    </h3>
  );
  return (
    <section
      aria-label={title}
      className="grid min-w-0 content-start gap-2 bg-region px-[18px] pt-3 pb-3.5"
    >
      {tip === undefined ? heading : <Tooltip content={tip}>{heading}</Tooltip>}
      {children}
    </section>
  );
};

const Row = ({
  label,
  figure,
  swatch,
}: {
  readonly label: string;
  readonly figure: string;
  readonly swatch?: string;
}): ReactElement => (
  <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 border-b border-line py-1.5 text-label">
    <span className="flex items-center overflow-hidden text-ellipsis whitespace-nowrap">
      {swatch === undefined ? null : (
        <i aria-hidden="true" className={cx('mr-1.5 inline-block size-2 flex-none', swatch)} />
      )}
      {label}
    </span>
    <span className="text-right font-mono text-dim tabular-nums">{figure}</span>
  </div>
);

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
    <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-px border-t border-line bg-line">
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
                <Row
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
            <Row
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
                <Row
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
    </div>
  );
};
