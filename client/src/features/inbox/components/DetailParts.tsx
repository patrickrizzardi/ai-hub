import type { ReactElement, ReactNode, Ref } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { longAge, shortAge } from '../logic/present';
import { LINK_CLASS } from '@/components/ui/linkClass';

/**
 * How long ago something happened, as "4m" (`short`, for a list row) or "4m ago". It reads the
 * shared one-second clock itself, so a page full of text does not render again every second.
 */
export const Ago = ({
  iso,
  short = false,
}: {
  readonly iso: string;
  readonly short?: boolean;
}): ReactElement => {
  const now = useNow();
  return <>{short ? shortAge(iso, now) : longAge(iso, now)}</>;
};

/** A titled part of a detail: a small dim heading with its content under it. */
export const Section = ({
  title,
  label,
  aside,
  caps = false,
  children,
}: {
  readonly title: ReactNode;
  /** The region's name for screen readers, when the title alone does not say it. */
  readonly label?: string;
  /** Right-aligned beside the title: a count, a toggle. */
  readonly aside?: ReactNode;
  /** The title is a small uppercase caption, as the rule card's sections are drawn. */
  readonly caps?: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <section aria-label={label} className="grid min-w-0 gap-2.5">
    <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2">
      <h2
        className={cx(
          'm-0 leading-[1.2] font-medium text-dim',
          caps ? 'text-meta tracking-[0.06em] uppercase' : 'text-ui',
        )}
      >
        {title}
      </h2>
      {aside}
    </div>
    {children}
  </section>
);

/** Words someone wrote to the owner (an agent's reason, the owner's note): set off by a left rule. */
export const Quote = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <blockquote
    className={cx(
      'm-0 max-w-[90ch] border-l-2 border-line-strong py-0.5 pl-3.5 text-body leading-[1.6] whitespace-pre-wrap text-prose',
      className,
    )}
  >
    {children}
  </blockquote>
);

/** Markdown an agent wrote to the owner (a request for approval): set off by the same left rule as a Quote. */
export const QuotedMarkdown = ({ source }: { readonly source: string }): ReactElement => (
  <blockquote className="m-0 max-w-[90ch] border-l-2 border-line-strong py-0.5 pl-3.5 text-body leading-[1.6] text-prose">
    <Markdown source={source} />
  </blockquote>
);

/**
 * The top of a detail: the Inbox back button (a phone only), the kind and status tags with the
 * item's own id at their end, the title with its target's id after it, and one line of meta under it.
 */
export const DetailHeader = ({
  tags,
  ownId,
  title,
  titleId,
  meta,
  titleRef,
  onBack,
}: {
  readonly tags: ReactNode;
  /** The item's own id as ItemId's header form ("change #1947"): last in the tag row, right-aligned on a phone. */
  readonly ownId?: ReactNode;
  readonly title: ReactNode;
  /** The id of what the item is about ("agent #4") as ItemId's header form, right after the title. */
  readonly titleId?: ReactNode;
  readonly meta: ReactNode;
  readonly titleRef: Ref<HTMLHeadingElement>;
  readonly onBack: () => void;
}): ReactElement => (
  <header className="grid flex-none gap-2.5 border-b border-line-solid px-5 pt-4 pb-3.5 max-[760px]:px-4 max-[760px]:pt-3">
    <button
      type="button"
      onClick={onBack}
      className="-mt-1 -ml-2 hidden items-center gap-1 justify-self-start rounded-control border-0 bg-transparent py-2 pr-2.5 pl-1.5 text-ui leading-none font-medium text-dim hover:bg-surface-2 hover:text-fg max-[760px]:inline-flex"
    >
      <Icon name="chevron" size={16} className="rotate-180" />
      Inbox
    </button>
    <div className="flex flex-wrap items-center gap-1.5">
      {tags}
      {ownId === undefined ? null : <span className="ml-2 max-[760px]:ml-auto">{ownId}</span>}
    </div>
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="m-0 text-title font-semibold tracking-[-0.015em] [overflow-wrap:anywhere] focus-visible:outline-offset-4"
      >
        {title}
      </h1>
      {titleId}
    </div>
    <div className="text-ui leading-normal text-dim">{meta}</div>
  </header>
);

/** A link or a button that goes to something else in the hub: cyan with a dotted underline. */
export const linkClass = `${LINK_CLASS} hover:decoration-acc`;
