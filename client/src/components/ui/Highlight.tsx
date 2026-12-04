import type { ReactElement } from 'react';

import { matchMark } from './ItemId';

/**
 * `text` with the first place `query` appears (any case, trimmed) marked as a search match; the
 * text unchanged when the query is empty or not in it. O(text) time.
 */
export const Highlight = ({
  text,
  query,
}: {
  readonly text: string;
  readonly query: string;
}): ReactElement => {
  const needle = query.trim().toLowerCase();
  const at = needle === '' ? -1 : text.toLowerCase().indexOf(needle);
  if (at < 0) {
    return <>{text}</>;
  }
  const end = at + needle.length;
  return (
    <>
      {text.slice(0, at)}
      <mark className={matchMark}>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
};
