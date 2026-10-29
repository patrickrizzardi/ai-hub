import type { ReactElement } from 'react';

import { mixedLabel } from '@/lib/mixed';

import { SegmentedControl } from './SegmentedControl';
import { Tooltip } from './Tooltip';

/** The value "Keep" stands for: leave each item on its own value. */
export const keepValue = 'keep';

interface MixedValueProps<Value extends string> {
  /** The field's name: "Default model". */
  readonly label: string;
  /** Each selected item's current value. */
  readonly values: ReadonlyArray<Value>;
  readonly options: ReadonlyArray<Value>;
  /** The value to set on every item, or null to keep each as it is. */
  readonly value: Value | null;
  readonly onValueChange: (value: Value | null) => void;
}

/**
 * One setting across a multi-selection: the label, a "mixed: opus ×2, sonnet ×1" note when the
 * selection differs, and a segmented choice whose first option, Keep, leaves each item as it is.
 * A chosen value is staged, so it carries the staged underline.
 */
export const MixedValue = <Value extends string>({
  label,
  values,
  options,
  value,
  onValueChange,
}: MixedValueProps<Value>): ReactElement => {
  const mixed = mixedLabel(values);
  return (
    <div className="grid gap-[7px]">
      <div className="flex items-center gap-2.5 text-label leading-none font-medium text-dim">
        <span>{label}</span>
        {mixed === null ? null : (
          <Tooltip
            content={`The selected items have different values for ${label.toLowerCase()} today`}
          >
            <span tabIndex={0} className="ml-auto text-meta font-normal text-warn">
              {mixed}
            </span>
          </Tooltip>
        )}
      </div>
      <SegmentedControl<string>
        aria-label={label}
        staged={value !== null}
        value={value ?? keepValue}
        onValueChange={(next) => onValueChange(next === keepValue ? null : (next as Value))}
        segments={[
          {
            value: keepValue,
            label: 'Keep',
            tip: `Leave each one on its own ${label.toLowerCase()}`,
          },
          ...options.map((option) => ({ value: option, label: option })),
        ]}
      />
    </div>
  );
};
