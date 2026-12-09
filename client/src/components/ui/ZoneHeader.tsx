import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Badge } from './Badge';
import type { IconName } from './Icon';
import { Icon } from './Icon';

interface ZoneHeaderProps {
  /** The heading's id, for the section's `aria-labelledby`. */
  readonly id: string;
  readonly title: string;
  /** One or two sentences under the title: who can read what sits in this zone. */
  readonly description: ReactNode;
  /**
   * `sealed` is a zone only the hub reads (a green mark); `exposed` one the agents can read (an
   * amber mark, and the `badge` beside the title says so). `plain` is a zone that holds neither,
   * such as the toolchains a project's agents may run: a cyan mark.
   */
  readonly tone: 'sealed' | 'exposed' | 'plain';
  readonly icon: IconName;
  /** An amber tag after the title, such as "Agents can read these". */
  readonly badge?: string;
  /** Buttons at the right, such as Import .env and Add secret. */
  readonly actions?: ReactNode;
  /** On a phone the actions take their own line under the text, as wide as the line. */
  readonly actionsFullOnPhone?: boolean;
}

/**
 * The head of a trust zone on a page that lists secrets: a marked icon, the zone's name and who can
 * read what it holds, over a divider. The zone below it is a `<section aria-labelledby={id}>`.
 */
export const ZoneHeader = ({
  id,
  title,
  description,
  tone,
  icon,
  badge,
  actions,
  actionsFullOnPhone = false,
}: ZoneHeaderProps): ReactElement => (
  <div className="flex flex-wrap items-start gap-3 border-b border-line-solid pb-3">
    <span
      aria-hidden="true"
      className={cx(
        'grid size-[30px] flex-none place-items-center rounded-control',
        tone === 'exposed'
          ? 'bg-warn-soft text-warn ring-1 ring-warn-hair ring-inset'
          : 'bg-surface-2 ring-1 ring-line ring-inset',
        tone === 'sealed' && 'text-ok',
        tone === 'plain' && 'text-acc',
      )}
    >
      <Icon name={icon} size={15} />
    </span>
    <div className="grid min-w-0 flex-1 basis-[280px] gap-[3px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id} className="m-0 text-[15px] leading-[1.3] font-semibold">
          {title}
        </h2>
        {badge === undefined ? null : (
          <Badge tone="warn" size="sm">
            {badge}
          </Badge>
        )}
      </div>
      <p className="m-0 max-w-[680px] text-ui leading-normal text-dim">{description}</p>
    </div>
    {actions === undefined ? null : (
      <div
        className={cx(
          'flex flex-none flex-wrap items-center gap-2',
          actionsFullOnPhone && 'max-sm:w-full',
        )}
      >
        {actions}
      </div>
    )}
  </div>
);
