import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from 'react';
import { Children, isValidElement } from 'react';
import { Link, useInRouterContext } from 'react-router';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { cx } from '@/lib/cx';
import { htmlAsCode, separateSectionTags } from '@/lib/htmlAsCode';
import { hubPathLinks, opensInNewTab } from '@/lib/hubPathLinks';

import { CodeBlock } from './CodeBlock';

const headingText = 'm-0 font-semibold tracking-[-0.01em]';

/** `pre` holds a fenced block's `code` element; hand its text and language to the CodeBlock. */
const Pre = ({ children }: ComponentProps<'pre'>): ReactElement => {
  const [child] = Children.toArray(children);
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const language = /language-(\S+)/.exec(child.props.className ?? '')?.[1];
    const text = Children.toArray(child.props.children)
      .filter((part): part is string => typeof part === 'string')
      .join('')
      .replace(/\n$/, '');
    return <CodeBlock code={text} language={language} />;
  }
  return <pre>{children}</pre>;
};

const linkLook = 'border-0 border-b border-acc-dash text-acc no-underline hover:text-acc-2';

/** An address on this hub: one slash then a path, never `//host`. */
const isHubPath = (href: string): boolean => href.startsWith('/') && !href.startsWith('//');

/**
 * A hub page opens in this tab, through the router where there is one; a pull request's proof page
 * and an artifact open in a new one, so the conversation stays where it is.
 */
const HubLink = ({ path, children }: { path: string; children: ReactNode }): ReactElement => {
  const inRouter = useInRouterContext();
  if (opensInNewTab(path)) {
    return (
      <a href={path} target="_blank" rel="noreferrer noopener" className={linkLook}>
        {children}
      </a>
    );
  }
  return inRouter ? (
    <Link to={path} className={linkLook}>
      {children}
    </Link>
  ) : (
    <a href={path} className={linkLook}>
      {children}
    </a>
  );
};

const MessageLink = ({
  href,
  children,
}: {
  href: string | undefined;
  children: ReactNode;
}): ReactElement => {
  if (href === undefined || href === '') {
    return <span>{children}</span>;
  }
  if (isHubPath(href)) {
    return <HubLink path={href}>{children}</HubLink>;
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={linkLook}>
      {children}
    </a>
  );
};

const DOUBLE_CLICK = 2;

const selectWholeSpanOnDoubleClick = (event: MouseEvent<HTMLElement>): void => {
  if (event.detail !== DOUBLE_CLICK) {
    return;
  }
  event.preventDefault();
  window.getSelection()?.selectAllChildren(event.currentTarget);
};

const InlineCode = ({ children }: { children: ReactNode }): ReactElement => (
  <code
    onMouseDown={selectWholeSpanOnDoubleClick}
    className="rounded-chip bg-surface-2 px-[5px] py-px font-mono text-[0.88em] text-acc-2"
  >
    {children}
  </code>
);

const components: Components = {
  h1: ({ children }) => <h1 className={cx(headingText, 'mt-1 text-title')}>{children}</h1>,
  h2: ({ children }) => <h2 className={cx(headingText, 'mt-1 text-heading')}>{children}</h2>,
  h3: ({ children }) => <h3 className={cx(headingText, 'mt-1 text-heading')}>{children}</h3>,
  h4: ({ children }) => <h4 className={cx(headingText, 'text-prose')}>{children}</h4>,
  h5: ({ children }) => <h5 className={cx(headingText, 'text-prose')}>{children}</h5>,
  h6: ({ children }) => <h6 className={cx(headingText, 'text-prose')}>{children}</h6>,
  p: ({ children }) => <p className="m-0">{children}</p>,
  ul: ({ children }) => <ul className="m-0 grid list-disc gap-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="m-0 grid list-decimal gap-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="m-0 grid gap-2.5 border-l-2 border-line-solid pl-3 text-dim">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="m-0 border-0 border-t border-line" />,
  // an address the renderer refuses (javascript:) arrives empty; that link is plain text
  a: ({ href, children }) => <MessageLink href={href}>{children}</MessageLink>,
  // An image is a request to a server the agent chose, made the moment the page renders. It is
  // shown as its alt text instead.
  img: ({ alt }) => <span className="text-dim">{alt === undefined ? '' : `[image: ${alt}]`}</span>,
  code: ({ children }) => <InlineCode>{children}</InlineCode>,
  pre: Pre,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-row">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th
      {...(style === undefined ? {} : { style })}
      className="border-0 border-b border-line px-2.5 py-1.5 text-left font-medium text-dim"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td
      {...(style === undefined ? {} : { style })}
      className="border-0 border-b border-line px-2.5 py-[7px]"
    >
      {children}
    </td>
  ),
};

// Inline: a paragraph is just its text, so the source sits in a line of other text.
const inlineComponents: Components = { ...components, p: ({ children }) => <>{children} </> };

const blockLook = {
  answer: 'gap-2.5 text-prose',
  bubble: 'gap-1.5 text-body leading-normal',
  narration:
    'gap-2 text-body leading-[1.6] text-(--color-prose) [&_ol]:gap-[3px] [&_strong]:font-semibold [&_strong]:text-fg [&_ul]:gap-[3px]',
} as const;

interface MarkdownProps {
  readonly source: string;
  /**
   * `answer` is a final answer's full typography; `bubble` the tighter text in a message bubble;
   * `narration` the agent's text between tool calls, a step below the answer; `inline` a short phrase set inside a line of other text (an option label), with no block
   * wrapper or spacing of its own.
   */
  readonly size?: 'answer' | 'bubble' | 'narration' | 'inline';
}

export const Markdown = ({ source, size = 'answer' }: MarkdownProps): ReactElement =>
  size === 'inline' ? (
    <span>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, htmlAsCode, hubPathLinks]}
        components={inlineComponents}
      >
        {separateSectionTags(source)}
      </ReactMarkdown>
    </span>
  ) : (
    <div className={cx('grid min-w-0 grid-cols-[minmax(0,1fr)]', blockLook[size])}>
      <ReactMarkdown remarkPlugins={[remarkGfm, htmlAsCode, hubPathLinks]} components={components}>
        {separateSectionTags(source)}
      </ReactMarkdown>
    </div>
  );
