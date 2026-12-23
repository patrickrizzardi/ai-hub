import type { ReactElement, ReactNode } from 'react';
import { useId } from 'react';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/Icon';
import { swatchClass } from '@/components/ui/Legend';
import { NoteTag } from '@/components/ui/NoteTag';
import { Spinner } from '@/components/ui/Spinner';
import { budgetTone } from '@/components/ui/TokenSummary';
import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';

import type { PromptItem } from '../api/types';
import type { BudgetItem, PromptTexts } from './usePromptTexts';
import { isCliOwned, isDeferred, itemKey } from './usePromptTexts';

const wellBody =
  'm-0 max-h-[232px] overflow-auto px-3 py-2.5 font-mono text-small leading-[1.6] text-prose [overflow-wrap:anywhere]';

const muted = 'm-0 text-small leading-normal text-dim';

/** What the item's well says it holds: "Sent as written · 1.2k tokens". */
const Caption = ({
  lead,
  tokens,
}: {
  readonly lead: string;
  readonly tokens: number | null;
}): ReactElement => (
  <span className="text-micro leading-[1.2] text-dim [&_b]:font-mono [&_b]:font-medium [&_b]:text-fg">
    {lead} · <b>{formatTokens(tokens)}</b> tokens
  </span>
);

/** A dark well with a caption and Copy over a body that scrolls. */
const Well = ({
  caption,
  copy,
  copyLabel,
  children,
}: {
  readonly caption: ReactElement;
  readonly copy: string;
  readonly copyLabel: string;
  readonly children: ReactElement;
}): ReactElement => (
  <div className="min-w-0 rounded-control bg-bg ring-1 ring-line ring-inset">
    <div className="flex items-center justify-between gap-2 border-b border-line py-[3px] pr-1 pl-3">
      {caption}
      <CopyButton text={copy} label={copyLabel} />
    </div>
    {children}
  </div>
);

const Status = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex items-center gap-2 rounded-control bg-bg px-3 py-3 text-small leading-normal text-dim ring-1 ring-line ring-inset">
    {children}
  </div>
);

/** An item the hub holds no text for: only what is not shown, and why. */
const NotShown = ({
  lead,
  note,
}: {
  readonly lead: string;
  readonly note: string | undefined;
}): ReactElement => (
  <p className="m-0 border-l-2 border-line-strong py-0.5 pl-3 text-small leading-[1.55] text-dim">
    <b className="mb-0.5 block font-medium text-prose">{lead}</b>
    {note}
  </p>
);

const ItemText = ({
  item,
  found,
}: {
  readonly item: BudgetItem;
  readonly found: PromptItem;
}): ReactElement => {
  if (found.text === null) {
    return <NotShown lead="No text to show." note={found.note} />;
  }
  if (item.kind === 'tools') {
    return (
      <>
        <Well
          caption={<Caption lead="Built-in tools" tokens={found.tokens} />}
          copy={found.text}
          copyLabel={`Copy ${item.label} names`}
        >
          <ul
            role="region"
            aria-label={`${item.label} names`}
            tabIndex={0}
            className={cx(wellBody, 'grid list-none gap-0.5')}
          >
            {found.text.split('\n').map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </Well>
        {found.note === undefined ? null : <p className={muted}>{found.note}</p>}
      </>
    );
  }
  return (
    <Well
      caption={<Caption lead="Sent as written" tokens={found.tokens} />}
      copy={found.text}
      copyLabel={`Copy ${item.label} text`}
    >
      <pre
        role="region"
        aria-label={`${item.label} text`}
        tabIndex={0}
        className={cx(wellBody, 'whitespace-pre-wrap')}
      >
        <code>{found.text}</code>
      </pre>
    </Well>
  );
};

/** What an expanded item shows: its text, a wait for it, or a way to ask again. */
const Peek = ({
  item,
  texts,
}: {
  readonly item: BudgetItem;
  readonly texts: PromptTexts;
}): ReactElement => {
  if (isCliOwned(item)) {
    return <NotShown lead="Owned by the Claude Code CLI. No text to show." note={item.note} />;
  }
  if (texts.status === 'error') {
    return (
      <Status>
        <span role="alert" className="flex flex-1 flex-wrap items-center justify-between gap-2">
          <span>The text could not be loaded: {texts.failure}</span>
          <Button variant="ghost" size="sm" onClick={texts.retry}>
            Retry
          </Button>
        </span>
      </Status>
    );
  }
  const found = texts.status === 'ready' ? texts.of(item) : undefined;
  if (found === undefined) {
    return (
      <Status>
        <Spinner size={14} label={`Loading ${item.label}`} />
        Loading the text…
      </Status>
    );
  }
  return <ItemText item={item} found={found} />;
};

/**
 * The prompt budget's items in request order, one bullet each: its swatch, name, tokens and a
 * chevron. A bullet opens in place to the item's text, any number at once; all start closed.
 */
export const BudgetItems = ({
  items,
  texts,
  open,
  onToggle,
}: {
  readonly items: ReadonlyArray<BudgetItem>;
  readonly texts: PromptTexts;
  /** The keys (`itemKey`) of the items that are open. */
  readonly open: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
}): ReactElement => {
  const prefix = useId();
  return (
    <ul aria-label="Prompt budget items" className="m-0 grid list-none gap-0.5 p-0 text-label">
      {items.map((item, index) => {
        const deferred = isDeferred(item);
        const toneIndex = items.slice(0, index).filter((earlier) => !isDeferred(earlier)).length;
        const key = itemKey(item);
        const isOpen = open.has(key);
        const peekId = `${prefix}-peek-${index}`;
        return (
          <li key={key}>
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={peekId}
              onClick={() => onToggle(key)}
              className={cx(
                '-mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-control border-0 px-2 py-[7px] text-left text-label leading-[1.2] hover:bg-surface-2 hover:text-fg',
                isOpen ? 'bg-surface-2 text-fg' : 'bg-transparent text-dim',
              )}
            >
              <i
                aria-hidden="true"
                className={cx(
                  'inline-block size-2 flex-none rounded-chip',
                  deferred
                    ? 'ring-1 ring-line-strong ring-inset'
                    : swatchClass(budgetTone(toneIndex)),
                )}
              />
              <span className="min-w-0">{item.label}</span>
              {isCliOwned(item) ? <NoteTag tone="neutral">CLI</NoteTag> : null}
              {deferred ? (
                <NoteTag
                  tone="neutral"
                  tip="Loaded when the agent asks for it, so not in the figure above"
                >
                  On demand
                </NoteTag>
              ) : null}
              <span className="flex-1" />
              <span className="font-mono text-fg">{formatTokens(item.tokens)}</span>
              <Icon
                name="chevron"
                size={12}
                className={cx('transition-transform', isOpen ? 'rotate-90 text-acc' : 'text-dim')}
              />
            </button>
            <div id={peekId} hidden={!isOpen} className="mt-1 mb-2 grid gap-2">
              {isOpen ? <Peek item={item} texts={texts} /> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
};
