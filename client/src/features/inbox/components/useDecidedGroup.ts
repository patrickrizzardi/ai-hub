import { useState } from 'react';

/**
 * Whether the list's Decided group shows its rows. Without a search the page decides (`open`); a
 * search opens it by itself while it holds matches, and clicking it still folds it until the search
 * is cleared.
 */
export const useDecidedGroup = (
  searching: boolean,
  open: boolean,
  onOpenChange: (open: boolean) => void,
): {
  readonly shown: boolean;
  readonly toggle: () => void;
  /** Call as the query changes: clearing it forgets a fold made during the search. */
  readonly queryChanged: (query: string) => void;
} => {
  const [foldedInSearch, setFoldedInSearch] = useState(false);
  return {
    shown: searching ? !foldedInSearch : open,
    toggle: () => (searching ? setFoldedInSearch(!foldedInSearch) : onOpenChange(!open)),
    queryChanged: (query) => {
      if (query.trim() === '') {
        setFoldedInSearch(false);
      }
    },
  };
};
