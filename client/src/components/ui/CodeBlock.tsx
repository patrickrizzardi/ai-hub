import type { ReactElement } from 'react';

import { CopyButton } from './CopyButton';

/**
 * Code as the transcript shows it: a dark well with the language in the top-left corner and Copy
 * in the top-right. Long lines scroll inside the block. The text is shown as written, never
 * parsed, so markup in it stays text.
 */
export const CodeBlock = ({
  code,
  language,
}: {
  readonly code: string;
  /** "typescript", "html"; leave it off for plain output. */
  readonly language?: string | undefined;
}): ReactElement => (
  <div className="relative min-w-0 rounded-control bg-bg ring-1 ring-line ring-inset">
    {language === undefined ? null : (
      <span className="absolute top-2 left-3 font-mono text-micro text-faint">{language}</span>
    )}
    <div className="absolute top-[5px] right-1.5">
      <CopyButton text={code} />
    </div>
    {/* focusable so a keyboard user can scroll a long line */}
    <pre
      tabIndex={0}
      className="m-0 overflow-x-auto px-3.5 pt-[30px] pb-3 font-mono text-label leading-[1.6] text-fg"
    >
      <code>{code}</code>
    </pre>
  </div>
);
