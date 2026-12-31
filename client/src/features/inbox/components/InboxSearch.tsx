import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { SearchBox } from '@/components/ui/SearchBox';

/** The Inbox list's search box: full list width, between the heading and the kind chips. */
export const InboxSearchBox = ({
  query,
  onQueryChange,
}: {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}): ReactElement => (
  <div className="flex-none px-2 pb-2.5">
    <SearchBox
      value={query}
      onValueChange={onQueryChange}
      clearable
      aria-label="Search the Inbox"
      placeholder="Search titles, text or #id"
      className="max-[760px]:min-h-11"
    />
  </div>
);

/** "3 of 9 items match · 2 waiting, 1 decided": how many the query found and where they sit. */
export const SearchCount = ({
  found,
  searched,
  waiting,
  decided,
}: {
  readonly found: number;
  readonly searched: number;
  readonly waiting: number;
  readonly decided: number;
}): ReactElement => (
  <p aria-live="polite" className="m-0 px-4 pb-2.5 text-label text-dim">
    {found} of {searched} items match
    {found === 0
      ? null
      : ` · ${[waiting > 0 ? `${waiting} waiting` : null, decided > 0 ? `${decided} decided` : null]
          .filter((part) => part !== null)
          .join(', ')}`}
  </p>
);

/**
 * What the list shows when the query finds nothing: in the chosen kind while other kinds match
 * (with the way to see them), or in every kind. A search never changes the open item.
 */
export const NoMatches = ({
  query,
  kindWords,
  searched,
  otherKindMatches,
  onShowAllKinds,
  onClear,
}: {
  readonly query: string;
  /** The chosen kind in a sentence ("approvals"); null when every kind was searched. */
  readonly kindWords: string | null;
  readonly searched: number;
  /** How many items of the other kinds match; shown only when a kind is chosen. */
  readonly otherKindMatches: number;
  readonly onShowAllKinds: () => void;
  readonly onClear: () => void;
}): ReactElement => {
  const inKind = kindWords !== null && otherKindMatches > 0;
  return (
    <div className="grid gap-2 px-4 py-5">
      <h2 className="m-0 text-body leading-[1.3] font-semibold text-fg">
        {inKind ? `No ${kindWords} match “${query.trim()}”` : `Nothing matches “${query.trim()}”`}
      </h2>
      <p className="m-0 text-ui leading-normal text-dim">
        {inKind
          ? `${plural(otherKindMatches, 'item')} of other kinds ${otherKindMatches === 1 ? 'matches' : 'match'}.`
          : `Searched all ${searched} items, waiting and decided, of every kind.`}
      </p>
      <div className="mt-1 flex flex-wrap gap-2">
        {inKind ? (
          <Button className="max-[760px]:min-h-11" onClick={onShowAllKinds}>
            Show all kinds
          </Button>
        ) : null}
        <Button variant="secondary" className="max-[760px]:min-h-11" onClick={onClear}>
          Clear search
        </Button>
      </div>
    </div>
  );
};
