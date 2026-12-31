import type { ReactElement } from 'react';

import { CopyButton } from './CopyButton';
import { DiffLines, isDiffLanguage } from './DiffLines';

export const CodeBlock = ({
  code,
  language,
  caption,
  copyLabel,
  copyIcon = false,
}: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly caption?: string;
  readonly copyLabel?: string;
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
