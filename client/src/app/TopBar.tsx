import type { ReactElement, ReactNode } from 'react';
import { NavLink } from 'react-router';

import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { LogoMark } from '@/components/ui/LogoMark';
import { cx } from '@/lib/cx';

export interface NavSection {
  readonly to: string;
  readonly label: string;
  readonly icon: IconName;
}

/** The hub's sections, left to right in the top bar. A section appears here when its page does. */
export const navSections: ReadonlyArray<NavSection> = [
  { to: '/hub', label: 'Hub', icon: 'hub' },
  { to: '/board', label: 'Board', icon: 'board' },
  { to: '/inbox', label: 'Inbox', icon: 'inbox' },
  { to: '/lessons', label: 'Lessons', icon: 'lessons' },
  { to: '/sessions', label: 'Sessions', icon: 'session' },
  { to: '/library', label: 'Library', icon: 'library' },
  { to: '/org', label: 'Org', icon: 'org' },
  { to: '/projects', label: 'Projects', icon: 'projects' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

interface TopBarProps {
  /** The always-on meters (context fill, the 5-hour window, weekly use), as Meter elements. */
  readonly meters?: ReactNode;
  /** How many items wait in a section, by its `to`: shown as a count beside its name. */
  readonly counts?: Readonly<Record<string, number>>;
  readonly chatOpen?: boolean;
  /** The signed-in user's name: the avatar shows its initials and is named by it. */
  readonly userName?: string;
  readonly onChatClick?: () => void;
}

/**
 * The bar across the top: logo mark, sections left-aligned, the meters, a chat icon and the
 * avatar. No search, alerts or theme buttons. The nav item for the current page gets the raised
 * fill and a cyan bottom edge.
 */
export const TopBar = ({
  meters,
  counts = {},
  chatOpen = false,
  onChatClick,
  userName,
}: TopBarProps): ReactElement => (
  <header className="flex items-stretch gap-[18px] bg-rail pr-3 pl-4">
    <LogoMark />
    <nav aria-label="Sections" className="mr-auto flex min-w-0 gap-0.5 overflow-x-auto">
      {navSections.map((section) => {
        const count = counts[section.to] ?? 0;
        return (
          <NavLink
            key={section.to}
            to={section.to}
            {...(count > 0 ? { 'aria-label': `${section.label}, ${count} waiting` } : {})}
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
                {count > 0 ? (
                  <Badge tone="warn" size="sm" mono className="px-[5px]">
                    {count}
                  </Badge>
                ) : null}
              </>
            )}
          </NavLink>
        );
      })}
    </nav>
    {meters === undefined ? null : (
      <div className="flex items-center gap-[22px] py-2 max-lg:hidden @max-[1560px]:gap-4">
        {meters}
      </div>
    )}
    <div className="flex items-center max-[760px]:hidden">
      <IconButton
        aria-label="Chat"
        active={chatOpen}
        {...(onChatClick === undefined ? {} : { onClick: onChatClick })}
      >
        <Icon name="chat" size={15} />
      </IconButton>
    </div>
    <div className="flex items-center">
      <Avatar {...(userName === undefined ? {} : { name: userName })} />
    </div>
  </header>
);
