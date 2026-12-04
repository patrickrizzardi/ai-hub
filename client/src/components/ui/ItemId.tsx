import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';
import type { CopyState } from '@/lib/useCopy';
import { useCopy } from '@/lib/useCopy';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface ItemIdProps {
  /** A numbered item's number, or a UUID: a UUID shows its first 8 characters. */
  readonly id: number | string;
  /**
   * What kind of item it is: "rule", "change". Given, the id is the header form, a copy button
   * that reads "rule #2"; left out, it is the row form, plain text to select.
   */
  readonly kind?: string;
  /** Row form only: the search found the item by this id, so it is marked as matched text is. */
  readonly marked?: boolean;
}

/** What lands on the clipboard and in the DOM: "2" or the whole UUID, never the short form. */
const bareId = (id: number | string): string => String(id);

/** What the eye reads: "#2", or the whole UUID that the CSS clips to its first 8 characters. */
const shownId = (id: number | string): string => (typeof id === 'number' ? `#${id}` : id);

/** 8 characters and the ellipsis; the full id stays in the text, so selecting it copies all of it. */
const clipUuid = (id: number | string): string | false =>
  typeof id === 'string' && 'inline-block max-w-[9ch] overflow-hidden align-bottom text-ellipsis';

/** A search match: the text stays bright on a cyan wash, with an underline so it is not colour alone. */
export const matchMark =
  'rounded-[2px] bg-acc-soft text-fg underline decoration-acc underline-offset-[3px]';

const COPIED_FOR_MS = 1200;

const stateColour: Record<CopyState, string> = {
  idle: 'text-dim',
  copied: 'text-ok',
  failed: 'text-crit',
};

/**
 * The id of an item an agent can name. A row shows it as plain text, dim and selectable, so the
 * row's own button stays the only click target; a header shows it as a copy button.
 */
export const ItemId = ({ id, kind, marked = false }: ItemIdProps): ReactElement => {
  if (kind === undefined) {
    return (
      <span
        className={cx(
          'font-mono text-micro leading-none font-medium whitespace-nowrap text-dim tabular-nums select-all',
          clipUuid(id),
          marked && matchMark,
        )}
      >
        {shownId(id)}
      </span>
    );
  }
  return <ItemIdButton id={id} kind={kind} />;
};

const ItemIdButton = ({
  id,
  kind,
}: {
  readonly id: number | string;
  readonly kind: string;
}): ReactElement => {
  const { state, copy } = useCopy(bareId(id), COPIED_FOR_MS);
  const label = {
    idle: `Copy ${kind} ${shownId(id)}`,
    copied: `Copied ${bareId(id)}`,
    failed: `Not copied ${bareId(id)}`,
  }[state];
  return (
    <Tooltip content={`Copy ${kind} id ${bareId(id)}`}>
      <button
        type="button"
        aria-live="polite"
        aria-label={label}
        onClick={copy}
        className={cx(
          '-mx-0.5 inline-flex h-6 flex-none items-center gap-[5px] rounded-chip border-0 bg-transparent px-1.5 font-mono text-[11.5px] leading-none font-medium whitespace-nowrap tabular-nums',
          'hover:bg-hover hover:text-fg focus-visible:text-fg focus-visible:outline-1 focus-visible:outline-acc max-[760px]:h-8',
          // the copy mark shows on hover and focus, always on a phone, which has no hover
          state === 'idle' &&
            '[&>svg]:opacity-0 hover:[&>svg]:opacity-100 focus-visible:[&>svg]:opacity-100 max-[760px]:[&>svg]:opacity-100',
          stateColour[state],
        )}
      >
        <span aria-hidden="true" className="font-sans font-normal">
          {kind}
        </span>
        <span aria-hidden="true" className={cx(clipUuid(id))}>
          {shownId(id)}
        </span>
        {state === 'idle' ? null : (
          <span aria-hidden="true" className="font-sans font-normal">
            {state === 'copied' ? 'Copied' : 'Not copied'}
          </span>
        )}
        <Icon name={state === 'copied' ? 'check' : 'copy'} size={12} strokeWidth={2} />
      </button>
    </Tooltip>
  );
};
