import type { KeyboardEvent, ReactElement, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { Emoji } from './emojiData';
import { emojiGroups, quickReactions } from './emojiData';
import { recentEmoji, searchEmoji } from './emojiSearch';
import { readRecent } from './recentEmoji';

const COLUMNS = 8;

const cellLook =
  'grid min-w-6 place-items-center rounded-control border-0 bg-transparent p-0 text-emoji-pick hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc';

const EmojiCell = ({
  item,
  phone,
  onPick,
}: {
  readonly item: Emoji;
  readonly phone: boolean;
  readonly onPick: (char: string) => void;
}): ReactElement => (
  <button
    type="button"
    data-emoji=""
    aria-label={item.name}
    title={item.name}
    onClick={() => onPick(item.char)}
    className={cx(cellLook, phone ? 'h-11' : 'h-9')}
  >
    {item.char}
  </button>
);

const gridKeys: Record<string, number> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS,
};

const moveAmongEmoji = (
  event: KeyboardEvent<HTMLElement>,
  search: HTMLInputElement | null,
): void => {
  const step = gridKeys[event.key];
  if (step === undefined) {
    return;
  }
  const cells = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-emoji]')];
  const at = cells.findIndex((cell) => cell === document.activeElement);
  if (at === -1) {
    return;
  }
  event.preventDefault();
  const next = at + step;
  if (next < 0) {
    search?.focus();
    return;
  }
  cells[Math.min(next, cells.length - 1)]?.focus();
};

const QuickRow = ({
  phone,
  onPick,
}: {
  readonly phone: boolean;
  readonly onPick: (char: string) => void;
}): ReactElement => (
  <div
    role="group"
    aria-label="Quick reactions"
    onKeyDown={(event) => moveAmongEmoji(event, null)}
    className="grid grid-cols-8 gap-0.5"
  >
    {quickReactions.map((item) => (
      <EmojiCell key={item.char} item={item} phone={phone} onPick={onPick} />
    ))}
  </div>
);

const AllEmoji = ({
  phone,
  onPick,
  searchRef,
}: {
  readonly phone: boolean;
  readonly onPick: (char: string) => void;
  readonly searchRef: RefObject<HTMLInputElement | null>;
}): ReactElement => {
  const [query, setQuery] = useState('');
  const [groupId, setGroupId] = useState(emojiGroups[0]?.id ?? '');
  const [recent] = useState(() => recentEmoji(readRecent()));
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => searchRef.current?.focus(), [searchRef]);
  const searching = query.trim() !== '';
  const found = searching ? searchEmoji(query) : [];
  const group = emojiGroups.find((candidate) => candidate.id === groupId) ?? emojiGroups[0];
  const shown = searching ? found : (group?.emoji ?? []);
  return (
    <div className="grid gap-1">
      <label className="flex h-8 items-center gap-2 rounded-control bg-surface px-2.5 text-ui ring-1 ring-acc focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-acc">
        <Icon name="search" size={14} className="text-dim" />
        <input
          ref={searchRef}
          type="search"
          aria-label="Search emoji"
          placeholder="Search emoji"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              gridRef.current?.querySelector<HTMLButtonElement>('button[data-emoji]')?.focus();
            }
          }}
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-ui text-fg outline-none placeholder:text-placeholder"
        />
        {searching ? <span className="font-mono text-small text-dim">{found.length}</span> : null}
      </label>
      <div ref={gridRef} onKeyDown={(event) => moveAmongEmoji(event, searchRef.current)}>
        {searching && found.length === 0 ? (
          <div className="grid justify-items-start gap-1 px-0.5 py-2">
            <p className="m-0 text-ui text-prose">No emoji match “{query.trim()}”.</p>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              className="rounded-control border-0 bg-transparent px-2 py-1.5 text-ui text-dim hover:bg-hover hover:text-fg"
            >
              Clear search
            </button>
          </div>
        ) : (
          <>
            {!searching && recent.length > 0 ? (
              <>
                <div className="px-0.5 pt-1.5 pb-0.5 text-small text-dim">Recent</div>
                <div role="group" aria-label="Recent" className="grid grid-cols-8 gap-0.5">
                  {recent.map((item) => (
                    <EmojiCell key={item.char} item={item} phone={phone} onPick={onPick} />
                  ))}
                </div>
              </>
            ) : null}
            {searching ? null : (
              <div
                role="tablist"
                aria-label="Emoji groups"
                className="mt-2 mb-1 flex gap-0.5 border-0 border-b border-solid border-line"
              >
                {emojiGroups.map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    role="tab"
                    aria-selected={candidate.id === group?.id}
                    title={candidate.title}
                    aria-label={candidate.title}
                    onClick={() => setGroupId(candidate.id)}
                    className={cx(
                      phone ? 'h-11 min-w-11' : 'h-8 min-w-8',
                      'border-0 border-b-2 border-solid bg-transparent text-[16px] text-dim',
                      candidate.id === group?.id ? 'border-acc' : 'border-transparent',
                    )}
                  >
                    {candidate.mark}
                  </button>
                ))}
              </div>
            )}
            <div className="px-0.5 pt-1 pb-0.5 text-small text-dim">
              {searching ? 'Results' : group?.title}
            </div>
            <div
              role="group"
              aria-label={searching ? 'Search results' : group?.title}
              className={cx(
                'grid grid-cols-8 gap-0.5 overflow-y-auto',
                phone ? 'max-h-[min(264px,32dvh)]' : 'max-h-[184px]',
              )}
            >
              {shown.map((item) => (
                <EmojiCell key={item.char} item={item} phone={phone} onPick={onPick} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export const EmojiPicker = ({
  phone,
  onPick,
}: {
  readonly phone: boolean;
  readonly onPick: (char: string) => void;
}): ReactElement => {
  const [all, setAll] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <div className="grid gap-1.5 p-2">
      {all ? (
        <AllEmoji phone={phone} onPick={onPick} searchRef={searchRef} />
      ) : (
        <>
          <QuickRow phone={phone} onPick={onPick} />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-0 border-t border-solid border-line pt-1.5 text-small text-dim">
            <span>Sends at once. An idle agent starts a run.</span>
            <button
              type="button"
              onClick={() => setAll(true)}
              className={cx(
                'inline-flex items-center gap-1 rounded-control border-0 bg-transparent px-2 text-small text-dim hover:bg-hover hover:text-fg',
                phone ? 'min-h-11' : 'min-h-7',
              )}
            >
              All emoji
              <Icon name="chevron" size={12} />
            </button>
          </div>
        </>
      )}
    </div>
  );
};
