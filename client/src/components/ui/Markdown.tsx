import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from 'react';
import { Children, isValidElement } from 'react';
import { Link, useInRouterContext } from 'react-router';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { cx } from '@/lib/cx';
import { emojiChecklist } from '@/lib/emojiChecklist';
import { htmlAsCode, separateSectionTags } from '@/lib/htmlAsCode';
import { hubPathLinks, opensInNewTab } from '@/lib/hubPathLinks';

import { CodeBlock } from './CodeBlock';
import { ChecklistItem, isChecklist, isTaskItem } from './Checklist';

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

const remarkPlugins = [remarkGfm, emojiChecklist, htmlAsCode, hubPathLinks];

const components: Components = {
  h1: ({ children }) => <h1 className={headingText}>{children}</h1>,
  h2: ({ children }) => <h2 className={headingText}>{children}</h2>,
  h3: ({ children }) => <h3 className={headingText}>{children}</h3>,
  h4: ({ children }) => <h4 className={cx(headingText, 'text-prose')}>{children}</h4>,
  h5: ({ children }) => <h5 className={cx(headingText, 'text-prose')}>{children}</h5>,
  h6: ({ children }) => <h6 className={cx(headingText, 'text-prose')}>{children}</h6>,
  p: ({ children }) => <p className="m-0">{children}</p>,
  ul: ({ children, node }) => (
    <ul
      className="m-0 grid list-disc gap-1 pl-5"
      {...(isChecklist(node) ? { 'data-checklist': '' } : {})}
    >
      {children}
    </ul>
  ),
  ol: ({ children }) => <ol className="m-0 grid list-decimal gap-1 pl-5">{children}</ol>,
  li: ({ children, node }) =>
    isTaskItem(node) ? <ChecklistItem node={node}>{children}</ChecklistItem> : <li>{children}</li>,
  input: () => null,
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

const compactHeadings =
  '[&_h1]:mt-1 [&_h1]:text-title [&_h2]:mt-1 [&_h2]:text-heading [&_h3]:mt-1 [&_h3]:text-heading';

const HANGING_CHECKLIST =
  '[&>ul[data-checklist]]:pl-0 [&>ul[data-checklist]>li]:-ml-[1.25em] [&>ul[data-checklist]>li]:grid-cols-[1.25em_minmax(0,1fr)] @max-[520px]:[&>ul[data-checklist]]:pl-[1.25em]';

const LINE_CAP = '[&>:is(p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6)]:max-w-[34em]';

const sectionHeadings =
  '[&_:is(h1,h2,h3)]:-mb-1 [&_:is(h1,h2,h3)]:mt-3 [&>:is(h1,h2,h3):first-child]:mt-0 [&_h1]:text-title [&_h1]:leading-[1.25] [&_h2]:text-title [&_h2]:leading-[1.25] [&_h3]:leading-[1.3]';

const blockLook = {
  answer: `gap-2.5 text-prose ${compactHeadings}`,
  chat: `gap-3 text-[clamp(15px,14px+0.25cqi,16px)] leading-[1.6] text-prose ${LINE_CAP} ${sectionHeadings} ${HANGING_CHECKLIST}`,
  bubble: `gap-1.5 text-body leading-normal ${compactHeadings}`,
  narration: `gap-2 text-body leading-[1.6] text-(--color-prose) ${LINE_CAP} ${compactHeadings} [&_ol]:gap-[3px] [&_strong]:font-semibold [&_strong]:text-fg [&_ul]:gap-[3px]`,
} as const;

interface MarkdownProps {
  readonly source: string;
  /**
   * `answer` is the full typography of a document-like text; `chat` an agent's final answer in the session chat, at a reading size, a line cap and section spacing; `bubble` the tighter text in a message bubble;
   * `narration` the agent's text between tool calls, a step below the answer; `inline` a short phrase set inside a line of other text (an option label), with no block
   * wrapper or spacing of its own.
   */
  readonly size?: 'answer' | 'chat' | 'bubble' | 'narration' | 'inline';
}

const MarkdownBlock = ({
  source,
  size,
}: {
  readonly source: string;
  readonly size: Exclude<NonNullable<MarkdownProps['size']>, 'inline'>;
}): ReactElement => (
  <div className={cx('grid min-w-0 grid-cols-[minmax(0,1fr)]', blockLook[size])}>
    <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
      {separateSectionTags(source)}
    </ReactMarkdown>
  </div>
);

export const Markdown = ({ source, size = 'answer' }: MarkdownProps): ReactElement => {
  if (size === 'inline') {
    return (
      <span>
        <ReactMarkdown remarkPlugins={remarkPlugins} components={inlineComponents}>
          {separateSectionTags(source)}
        </ReactMarkdown>
      </span>
    );
  }
  if (size === 'chat') {
    return (
      <div className="@container min-w-0">
        <MarkdownBlock source={source} size={size} />
      </div>
    );
  }
  return <MarkdownBlock source={source} size={size} />;
};
