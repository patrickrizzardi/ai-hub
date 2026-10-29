import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';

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
const partTones = ['bg-acc', 'bg-acc-deep', 'bg-acc-2', 'bg-faint', 'bg-dim'] as const;

export interface BudgetPart {
  readonly label: string;
  /** Null for a part not measured yet: it shows a dash and takes no width. */
  readonly tokens: number | null;
}

/**
 * A total split into its parts: one thin bar in proportion, then a legend of each part and its
 * figure. Used for an agent's prompt budget.
 */
export const BudgetBar = ({
  parts,
  label,
}: {
  readonly parts: ReadonlyArray<BudgetPart>;
  /** Names the bar for screen readers: "Prompt budget". */
  readonly label: string;
}): ReactElement => {
  const total = parts.reduce((sum, part) => sum + (part.tokens ?? 0), 0);
  const tone = (index: number): string =>
    partTones[Math.min(index, partTones.length - 1)] ?? 'bg-dim';
  return (
    <div className="grid gap-3.5">
      <div
        role="img"
        aria-label={`${label}: ${parts.map((part) => `${part.label} ${formatTokens(part.tokens)}`).join(', ')}`}
        className="flex h-2 gap-0.5 overflow-hidden rounded-round"
      >
        {parts.map((part, index) =>
          part.tokens === null || part.tokens === 0 || total === 0 ? null : (
            <i
              key={part.label}
              className={cx('block h-full', tone(index))}
              style={{ width: `${((part.tokens / total) * 100).toFixed(2)}%` }}
            />
          ),
        )}
      </div>
      <ul className="m-0 grid list-none gap-2 p-0 text-label leading-none text-dim">
        {parts.map((part, index) => (
          <li key={part.label} className="flex justify-between gap-2">
            <span className="flex items-center">
              <i className={cx('mr-2 inline-block size-2 rounded-chip', tone(index))} />
              {part.label}
            </span>
            <span className="font-mono text-fg">{formatTokens(part.tokens)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};
