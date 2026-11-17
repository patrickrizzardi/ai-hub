import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { SshAccessLevel } from '../api/types';

const options: ReadonlyArray<{ readonly level: SshAccessLevel; readonly word: string }> = [
  { level: 'observe', word: 'Observe' },
  { level: 'admin', word: 'Admin' },
];

/**
 * The level of the agent's ssh base, as the mockup's joined segments (host-access, #tools): the
 * selected one has the raised fill, a bottom edge (cyan for observe, white for admin) and its glyph
 * (hollow circle, filled square), so the level never relies on colour. One radio group, so the
 * arrow keys move the choice; one click changes it. The None segment of the mockup is the tick
 * beside it, not a segment: the grant is per agent, not per server.
 */
export const LevelToggle = ({
  level,
  disabled,
  onChange,
}: {
  readonly level: SshAccessLevel;
  readonly disabled: boolean;
  readonly onChange: (level: SshAccessLevel) => void;
}): ReactElement => (
  <div
    role="radiogroup"
    aria-label="Access level"
    className={cx(
      'inline-grid h-[30px] w-[148px] grid-cols-2 overflow-hidden rounded-control border border-dim',
      disabled && 'opacity-60',
    )}
  >
    {options.map((option, position) => {
      const selected = option.level === level;
      return (
        <label
          key={option.level}
          className={cx(
            'relative inline-grid cursor-pointer grid-flow-col place-items-center gap-[5px] text-label leading-none font-medium text-prose has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-3 has-[:focus-visible]:outline-acc max-sm:min-h-11',
            position > 0 && 'border-l border-line-strong',
            !selected && !disabled && 'hover:bg-surface-2',
            selected && 'bg-hover text-fg',
            selected && option.level === 'observe' && 'shadow-[inset_0_-2px_0_var(--color-acc)]',
            selected && option.level === 'admin' && 'shadow-[inset_0_-2px_0_var(--color-fg)]',
            disabled && 'cursor-default',
          )}
        >
          <input
            type="radio"
            name="ssh-level"
            className="sr-only"
            value={option.level}
            checked={selected}
            disabled={disabled}
            onChange={() => onChange(option.level)}
          />
          {selected ? (
            <span
              aria-hidden="true"
              className={cx(
                'size-[7px] flex-none',
                option.level === 'admin' ? 'bg-fg' : 'rounded-round border-[1.5px] border-fg',
              )}
            />
          ) : null}
          {option.word}
        </label>
      );
    })}
  </div>
);
