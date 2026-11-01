import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';

import type { SwatchTone } from './Legend';
import { Legend, swatchClass } from './Legend';

/**
 * An attach list's one-line summary, "8 attached · 4.6k tokens": dim words with the figures in
 * <b>, which set in the mono face at full strength.
 */
export const TokenSummary = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 flex-none text-label leading-[1.3] text-dim [&_b]:font-mono [&_b]:font-medium [&_b]:text-fg">
    {children}
  </p>
);

/** The colours a budget's parts take, in order; the fifth and after are dim. */
const partTones = ['acc', 'acc-deep', 'acc-2', 'faint', 'dim'] as const;

/** The colour of the budget's part at `index`, shared by its bar, its legend and its item list. */
export const budgetTone = (index: number): SwatchTone =>
  partTones[Math.min(index, partTones.length - 1)] ?? 'dim';

export interface BudgetPart {
  readonly label: string;
  /** Null for a part not measured yet: it shows a dash and takes no width. */
  readonly tokens: number | null;
}

/** A total split into its parts: one thin bar, each part's width in proportion to its tokens. */
export const BudgetStrip = ({
  parts,
  label,
}: {
  readonly parts: ReadonlyArray<BudgetPart>;
  /** Names the bar for screen readers: "Prompt budget". */
  readonly label: string;
}): ReactElement => {
  const total = parts.reduce((sum, part) => sum + (part.tokens ?? 0), 0);
  return (
    <div
      role="img"
      aria-label={`${label}: ${parts.map((part) => `${part.label} ${formatTokens(part.tokens)}`).join(', ')}`}
      className="flex h-2 gap-0.5 overflow-hidden rounded-round"
    >
      {parts.map((part, index) =>
        part.tokens === null || part.tokens === 0 || total === 0 ? null : (
          <i
            key={part.label}
            className={cx('block h-full', swatchClass(budgetTone(index)))}
            style={{ width: `${((part.tokens / total) * 100).toFixed(2)}%` }}
          />
        ),
      )}
    </div>
  );
};

/**
 * A total split into its parts: the bar in proportion, then a legend of each part and its figure.
 */
export const BudgetBar = ({
  parts,
  label,
}: {
  readonly parts: ReadonlyArray<BudgetPart>;
  readonly label: string;
}): ReactElement => (
  <div className="grid gap-3.5">
    <BudgetStrip parts={parts} label={label} />
    <Legend
      items={parts.map((part, index) => ({
        label: part.label,
        tone: budgetTone(index),
        figure: formatTokens(part.tokens),
      }))}
    />
  </div>
);
