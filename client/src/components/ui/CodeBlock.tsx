import type { ReactElement } from 'react';

import { CopyButton } from './CopyButton';
import { DiffLines, isDiffLanguage } from './DiffLines';

/**
 * Code as the transcript shows it: a dark well with the language in the top-left corner and Copy
 * in the top-right. Long lines wrap inside the block, so the transcript never scrolls sideways. The
 * text is shown as written, never parsed, so markup in it stays text. A `diff` or `patch` block
 * draws its lines as the Inbox's diff rows; Copy still copies the raw text.
 */
export const CodeBlock = ({
  code,
  language,
  caption,
  copyLabel,
  copyIcon = false,
}: {
  readonly code: string;
  /** "typescript", "html"; leave it off for plain output. */
  readonly language?: string | undefined;
  /**
   * What the block holds, in words, in the language's corner ("Last lines from the container").
   * It is read as text, so it is set in the dimmer colour that passes 4.5:1, where a language tag is
   * only a hint.
   */
  readonly caption?: string;
  /** Names the Copy button when several blocks share a screen: "Copy ai-hub's last lines". */
  readonly copyLabel?: string;
  /** Copy leads with its mark, as the Services boards draw it. */
  readonly copyIcon?: boolean;
}): ReactElement => (
  <div className="relative min-w-0 rounded-control bg-bg ring-1 ring-line ring-inset">
    {language === undefined ? null : (
      <span className="absolute top-2 left-3 font-mono text-micro text-faint">{language}</span>
    )}
    {caption === undefined ? null : (
      <span className="absolute top-2 left-3 font-mono text-micro text-dim">{caption}</span>
    )}
    <div className="absolute top-[5px] right-1.5">
      <CopyButton
        text={code}
        icon={copyIcon}
        {...(copyLabel === undefined ? {} : { label: copyLabel })}
      />
    </div>
    {isDiffLanguage(language) ? (
      <DiffLines code={code} />
    ) : (
      <pre className="m-0 px-3.5 pt-[30px] pb-3 font-mono text-label leading-[1.6] break-words whitespace-pre-wrap text-fg">
        <code>{code}</code>
      </pre>
    )}
  </div>
);
