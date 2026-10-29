import type { ReactElement, ReactNode } from 'react';
import { NavLink } from 'react-router';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { cx } from '@/lib/cx';

export interface NavSection {
  readonly to: string;
  readonly label: string;
  readonly icon: IconName;
}

/** The hub's sections, left to right in the top bar. A section appears here when its page does. */
export const navSections: ReadonlyArray<NavSection> = [
  { to: '/hub', label: 'Hub', icon: 'hub' },
  { to: '/library', label: 'Library', icon: 'library' },
];

interface TopBarProps {
  /** The always-on meters (context fill, the 5-hour window, weekly use), as Meter elements. */
  readonly meters?: ReactNode;
  readonly chatOpen?: boolean;
  readonly onChatClick?: () => void;
}

/**
 * The bar across the top: logo mark, sections left-aligned, the meters, a chat icon and the
 * avatar. No search, alerts or theme buttons. The nav item for the current page gets the raised
 * fill and a cyan bottom edge.
 */
export const TopBar = ({ meters, chatOpen = false, onChatClick }: TopBarProps): ReactElement => (
  <header className="flex items-stretch gap-[18px] bg-rail pr-3 pl-4">
    <span role="img" aria-label="Hub" className="flex items-center">
      <span className="grid size-[18px] place-items-center rounded-round border-2 border-acc">
        <span className="size-1.5 rounded-round bg-acc" />
      </span>
    </span>
    <nav aria-label="Sections" className="mr-auto flex min-w-0 gap-0.5 overflow-x-auto">
      {navSections.map((section) => (
        <NavLink
          key={section.to}
          to={section.to}
          className={({ isActive }) =>
            cx(
              'flex items-center gap-[7px] px-3.5 text-ui leading-none font-medium whitespace-nowrap @max-[1400px]:px-[11px]',
              isActive
                ? 'bg-hover text-fg shadow-[inset_0_-2px_0_var(--color-acc)]'
                : 'text-dim hover:bg-surface-2 hover:text-fg',
            )
          }
        >
          {({ isActive }) => (
            <>
              <Icon
                name={section.icon}
                size={15}
                className={cx(isActive && 'text-acc', 'max-sm:hidden @max-[1400px]:hidden')}
              />
              {section.label}
            </>
          )}
        </NavLink>
      ))}
    </nav>
    {meters === undefined ? null : (
      <div className="flex items-center gap-[22px] py-2 max-lg:hidden @max-[1560px]:gap-4">
        {meters}
      </div>
    )}
    <div className="flex items-center">
      <IconButton
        aria-label="Chat"
        active={chatOpen}
        {...(onChatClick === undefined ? {} : { onClick: onChatClick })}
      >
        <Icon name="chat" size={15} />
      </IconButton>
    </div>
    <div className="flex items-center">
      <span
        role="img"
        aria-label="Your account"
        className="grid size-[30px] flex-none place-items-center rounded-round bg-hover text-fg"
      >
        <Icon name="user" size={16} />
      </span>
    </div>
  </header>
);
