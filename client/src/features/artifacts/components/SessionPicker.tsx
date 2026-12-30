import type { ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { SearchBox } from '@/components/ui/SearchBox';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatAgo } from '@/lib/duration';
import { useViewportFit } from '@/lib/useViewportFit';

import type { SessionView } from '../../sessions/api/types';
import { lastActivityAt } from '../../sessions/logic/sessionList';
import type { NameLookup } from '../logic/nameLookup';
import { nameText, nameOf } from '../logic/nameLookup';
import { AgentRing, LookedUpName } from './Atoms';

/** The most recent sessions the list offers besides the one that made the artifact. */
const RECENT_MAX = 15;

interface SessionPickerProps {
  readonly sessions: ReadonlyArray<SessionView>;
  /** The session that made the artifact, offered first and tagged. */
  readonly madeBy: string | null;
  readonly value: string | null;
  readonly onChange: (id: string) => void;
  readonly agentName: (session: SessionView) => NameLookup;
  readonly projectName: (session: SessionView) => NameLookup;
}

const recency = (session: SessionView): number => Date.parse(lastActivityAt(session));

const subline = (session: SessionView, project: string, now: number): string =>
  `${session.title ?? 'Untitled session'} · ${project} · ${formatAgo(now - recency(session))}`;

/**
 * "Chat with" (docs/mockups/artifacts.html, "Session picker"): a listbox with search, grouped
 * "Made this artifact" then "Recent sessions". Unsent marks go with the next message to whichever
 * session is picked.
 */
export const SessionPicker = ({
  sessions,
  madeBy,
  value,
  onChange,
  agentName,
  projectName,
}: SessionPickerProps): ReactElement => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const now = useNow();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // the panel sits 3px up into the row's bottom border, as it did at top-[52px]
  const panelPlacement = useViewportFit(root, panel, open, { gap: -3 });
  const labelId = useId();
  const buttonId = useId();
  const picked = sessions.find((session) => session.id === value);
  const maker = sessions.find((session) => session.id === madeBy);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const close = (event: Event): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !root.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return (): void => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const needle = query.trim().toLowerCase();
  const matches = (session: SessionView): boolean =>
    needle === '' ||
    `${nameOf(agentName(session)) ?? ''} ${session.title ?? ''} ${nameOf(projectName(session)) ?? ''}`
      .toLowerCase()
      .includes(needle);
  const recent = sessions
    .filter((session) => session.parentSessionId === null && !session.retired)
    .filter((session) => session.id !== maker?.id)
    .sort((a, b) => recency(b) - recency(a))
    .slice(0, RECENT_MAX);

  const option = (session: SessionView, tag?: string): ReactElement => (
    <button
      key={session.id}
      type="button"
      role="option"
      aria-selected={session.id === value}
      onClick={() => {
        onChange(session.id);
        setOpen(false);
        setQuery('');
      }}
      className={cx(
        'grid w-full cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-control border-0 px-2 py-[7px] text-left text-ui',
        session.id === value
          ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]'
          : 'bg-transparent hover:bg-hover',
      )}
    >
      <AgentRing name={nameOf(agentName(session))} />
      <span className="truncate">
        <LookedUpName lookup={agentName(session)} thing="agent" />
        {tag === undefined ? null : (
          <span className="ml-1.5 rounded-chip px-1 py-px text-micro text-dim ring-1 ring-line-strong ring-inset">
            {tag}
          </span>
        )}
      </span>
      <span
        className={cx(
          'inline-flex items-center gap-[5px] text-meta',
          session.state === 'idle' ? 'text-dim' : 'text-acc',
        )}
      >
        <span className="size-1.5 rounded-round bg-current" />
        {session.state === 'idle' ? 'Idle' : 'Working'}
      </span>
      <small className="col-span-2 col-start-2 truncate text-small text-dim">
        {subline(session, nameText(projectName(session), 'project'), now)}
      </small>
    </button>
  );

  return (
    <div ref={root} className="relative flex items-center gap-2 border-b border-line px-3 py-2.5">
      <span id={labelId} className="text-small text-dim">
        Chat with
      </span>
      <button
        type="button"
        id={buttonId}
        aria-haspopup="listbox"
        aria-expanded={open}
        // the name holds the visible text (WCAG 2.5.3): the label, then the picked session
        aria-labelledby={`${labelId} ${buttonId}`}
        onClick={() => setOpen(!open)}
        className="ring-field flex h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-surface px-2.5 text-left text-ui text-fg ring-1 ring-inset hover:bg-surface-2"
      >
        {picked === undefined ? (
          <span className="text-dim">Pick a session</span>
        ) : (
          <>
            <AgentRing name={nameOf(agentName(picked))} />
            <span className="truncate">
              <LookedUpName lookup={agentName(picked)} thing="agent" />{' '}
              <small className="text-small text-dim">· {picked.title ?? 'Untitled session'}</small>
            </span>
            {picked.id === madeBy ? (
              <span className="ml-auto rounded-chip px-[5px] py-0.5 text-micro whitespace-nowrap text-dim ring-1 ring-line-strong ring-inset">
                Made this
              </span>
            ) : null}
          </>
        )}
        <Icon
          name="chevron"
          size={14}
          className={cx('ml-auto rotate-90', picked?.id === madeBy && 'ml-0')}
        />
      </button>
      {open ? (
        <div
          ref={panel}
          style={panelPlacement}
          className="absolute inset-x-3 z-[6] grid gap-1.5 overflow-auto rounded-control bg-surface-2 p-2 shadow-float ring-1 ring-line-strong ring-inset"
        >
          <SearchBox
            value={query}
            onValueChange={setQuery}
            aria-label="Search sessions"
            placeholder="Search sessions"
            autoFocus
          />
          <div
            role="listbox"
            aria-label="Session to chat with"
            className="grid max-h-[320px] gap-0.5 overflow-auto"
          >
            {maker !== undefined && matches(maker) ? (
              <>
                <div className="px-1.5 pt-1.5 pb-0.5 text-meta text-dim">Made this artifact</div>
                {option(maker, 'Default')}
              </>
            ) : null}
            <div className="px-1.5 pt-1.5 pb-0.5 text-meta text-dim">Recent sessions</div>
            {recent.filter(matches).map((session) => option(session))}
            {recent.filter(matches).length === 0 ? (
              <div className="px-1.5 py-2 text-small text-dim">No session matches.</div>
            ) : null}
          </div>
          <div className="border-t border-line px-1.5 pt-1.5 text-small text-dim">
            Unsent marks go with your next message to whichever session you pick.
          </div>
        </div>
      ) : null}
    </div>
  );
};
