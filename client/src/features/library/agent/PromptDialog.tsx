import type { ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { BudgetStrip } from '@/components/ui/TokenSummary';
import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';

import type { AgentDetailView } from '../api/types';
import { OnDemandTag } from './BudgetItems';
import type { BudgetItem, PromptTexts } from './usePromptTexts';
import { isCliOwned, isDeferred, itemKey, upFrontParts } from './usePromptTexts';

const pad = (n: number): string => String(n).padStart(2, '0');

const prefersReducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** One piece of the prompt in the reader: a sticky divider with its name and size, then its text. */
const Piece = ({
  item,
  index,
  text,
  note,
  id,
  sectionRef,
}: {
  readonly item: BudgetItem;
  readonly index: number;
  /** The text the hub holds for it; null when the CLI owns it or the hub holds none. */
  readonly text: string | null;
  readonly note: string | undefined;
  readonly id: string;
  readonly sectionRef: (node: HTMLElement | null) => void;
}): ReactElement => {
  const cli = isCliOwned(item);
  const deferred = isDeferred(item);
  const names = item.kind === 'tools' && text !== null;
  return (
    <section ref={sectionRef} aria-labelledby={`${id}-h`}>
      <h3
        id={`${id}-h`}
        className={cx(
          'sticky top-0 z-[1] m-0 flex items-center gap-2.5 border-y border-line bg-surface px-[18px] py-[7px] text-label leading-[1.2] font-medium max-[760px]:flex-wrap max-[760px]:gap-y-0.5 max-[760px]:px-3.5',
          index === 0 && 'border-t-0',
          cli && '[border-bottom-style:dashed] border-b-line-strong',
        )}
      >
        <span className="font-mono text-micro font-normal text-dim">{pad(index + 1)}</span>
        <span className={cli ? 'text-dim' : 'text-fg'}>{item.label}</span>
        {deferred ? <OnDemandTag /> : null}
        {cli ? (
          <span className="font-normal whitespace-nowrap text-dim max-[760px]:order-5 max-[760px]:basis-full">
            not shown, owned by the CLI
          </span>
        ) : null}
        <span
          aria-hidden="true"
          className={cx(
            'h-0 min-w-3 flex-1 self-center border-t border-line-strong max-[760px]:hidden',
            cli && 'border-dashed',
          )}
        />
        <span className="font-mono text-meta font-normal whitespace-nowrap text-dim max-[760px]:ml-auto">
          {formatTokens(item.tokens)} tokens
        </span>
      </h3>
      {text === null ? null : (
        <pre
          className={cx(
            'm-0 px-[18px] pt-3.5 font-mono text-label leading-[1.65] [overflow-wrap:anywhere] whitespace-pre-wrap text-prose max-[760px]:px-3.5 max-[760px]:pt-3 max-[760px]:text-small',
            names ? 'pb-1.5' : 'pb-5 max-[760px]:pb-[18px]',
          )}
        >
          <code>{text}</code>
        </pre>
      )}
      {names && note !== undefined ? (
        <p className="m-0 px-[18px] pb-4 text-small leading-normal text-dim max-[760px]:px-3.5 max-[760px]:pb-3.5">
          {note}
        </p>
      ) : null}
    </section>
  );
};

/** The reader's body while the text is not here yet, or could not be read. */
const ReaderStatus = ({ texts }: { readonly texts: PromptTexts }): ReactElement =>
  texts.status === 'error' ? (
    <div
      role="alert"
      className="m-[18px] flex flex-wrap items-center justify-between gap-2 text-small leading-normal text-dim"
    >
      <span>The prompt could not be loaded: {texts.failure}</span>
      <Button variant="secondary" size="sm" onClick={texts.retry}>
        Retry
      </Button>
    </div>
  ) : (
    <div className="m-[18px] flex items-center gap-2 text-small text-dim">
      <Spinner size={14} label="Loading the prompt" />
      Loading the prompt…
    </div>
  );

const DialogBody = ({
  agent,
  texts,
}: {
  readonly agent: AgentDetailView;
  readonly texts: PromptTexts;
}): ReactElement => {
  const { items, upFrontTokens, complete } = agent.contextBreakdown;
  const prefix = useId();
  const reader = useRef<HTMLDivElement>(null);
  const index = useRef<HTMLOListElement>(null);
  const sections = useRef<Array<HTMLElement | null>>([]);
  const [current, setCurrent] = useState(0);
  const ready = texts.status === 'ready';

  // the piece whose divider the reader has scrolled to or past
  const syncIndex = (): void => {
    const top = (reader.current?.scrollTop ?? 0) + 4;
    let found = 0;
    sections.current.forEach((node, i) => {
      if (node !== null && node.offsetTop <= top) {
        found = i;
      }
    });
    setCurrent(found);
  };
  useEffect(() => {
    (index.current?.children[current] as HTMLElement | undefined)?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [current]);

  return (
    <>
      <div className="grid flex-none gap-2.5 border-b border-line px-[18px] pt-0.5 pb-3.5 max-[760px]:gap-2 max-[760px]:px-3.5 max-[760px]:pb-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-figure-sm font-semibold tracking-[-0.03em] text-acc">
            {formatTokens(upFrontTokens)}
          </span>
          <span className="max-w-[70ch] text-small leading-normal text-dim">
            {complete ? '' : 'at least '}tokens before the first message, in {items.length} pieces
          </span>
        </div>
        <div aria-hidden="true" className="max-[760px]:hidden">
          <BudgetStrip label="Prompt budget" parts={upFrontParts(items)} />
        </div>
        <p className="m-0 max-w-[70ch] text-small leading-normal text-dim">
          Copy all takes the pieces the hub holds, as written. The Claude Code CLI owns the tool
          schemas, the system line and the environment, so their text is not shown.
        </p>
      </div>
      <div className="flex min-h-0 flex-1 max-[760px]:flex-col">
        <ol
          ref={index}
          aria-label="Pieces of the prompt"
          className="relative m-0 grid w-[236px] flex-none list-none content-start gap-px overflow-auto border-r border-line p-0 px-2 pt-2 pb-3 max-[760px]:flex max-[760px]:w-auto max-[760px]:gap-1.5 max-[760px]:overflow-x-auto max-[760px]:overflow-y-hidden max-[760px]:border-r-0 max-[760px]:border-b max-[760px]:px-3 max-[760px]:py-2"
        >
          {items.map((item, i) => (
            <li key={itemKey(item)} className="max-[760px]:flex-none">
              <button
                type="button"
                aria-current={i === current ? 'true' : undefined}
                onClick={() => {
                  reader.current?.scrollTo({
                    top: sections.current[i]?.offsetTop ?? 0,
                    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                  });
                  reader.current?.focus({ preventScroll: true });
                }}
                className={cx(
                  'grid w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-1.5 rounded-control border-0 px-2 py-[7px] text-left text-label leading-[1.2] hover:bg-hover hover:text-fg',
                  'max-[760px]:flex max-[760px]:w-auto max-[760px]:gap-2 max-[760px]:px-2.5 max-[760px]:py-2 max-[760px]:whitespace-nowrap',
                  i === current
                    ? 'rounded-l-none bg-hover text-fg shadow-[inset_2px_0_0_var(--color-acc)] max-[760px]:rounded-control max-[760px]:shadow-[inset_0_-2px_0_var(--color-acc),inset_0_0_0_1px_var(--color-line)]'
                    : 'bg-transparent text-dim max-[760px]:shadow-[inset_0_0_0_1px_var(--color-line)]',
                )}
              >
                <span className="font-mono text-micro text-dim max-[760px]:hidden">
                  {pad(i + 1)}
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{item.label}</span>
                  {isDeferred(item) ? <OnDemandTag /> : null}
                </span>
                <span className="font-mono text-meta">{formatTokens(item.tokens)}</span>
              </button>
            </li>
          ))}
        </ol>
        <div
          ref={reader}
          tabIndex={0}
          role="region"
          aria-label="Prompt text"
          onScroll={syncIndex}
          className="relative min-w-0 flex-1 overflow-auto bg-bg pb-[40vh] focus-visible:outline-offset-[-2px] max-[760px]:pb-[50vh]"
        >
          {ready ? (
            items.map((item, i) => {
              const found = texts.of(item);
              return (
                <Piece
                  key={itemKey(item)}
                  item={item}
                  index={i}
                  text={found?.text ?? null}
                  note={found?.note}
                  id={`${prefix}-${i}`}
                  sectionRef={(node) => {
                    sections.current[i] = node;
                  }}
                />
              );
            })
          ) : (
            <ReaderStatus texts={texts} />
          )}
        </div>
      </div>
    </>
  );
};

/**
 * The whole system prompt in one place: its total and bar over an index of the pieces, and every
 * piece's text top to bottom in request order. The pieces the CLI owns are marked, with no text.
 */
export const PromptDialog = ({
  agent,
  texts,
  open,
  onOpenChange,
}: {
  readonly agent: AgentDetailView;
  readonly texts: PromptTexts;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactElement => {
  const held = agent.contextBreakdown.items.flatMap((item) => {
    const text = texts.status === 'ready' ? texts.of(item)?.text : null;
    return item.kind === 'tools' || text === null || text === undefined ? [] : [text];
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="large"
      title="Entire prompt"
      description={`${agent.name}’s prompt: every piece, in the order the model request carries it`}
      actions={
        texts.status === 'ready' ? (
          <CopyButton
            text={held.join('\n\n')}
            idleWord="Copy all"
            variant="secondary"
            className="py-2!"
          />
        ) : null
      }
    >
      <DialogBody agent={agent} texts={texts} />
    </Dialog>
  );
};
