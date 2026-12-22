import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactMark } from '../api/types';
import { isGuest } from '../logic/marks';

export const GuestTag = (): ReactElement => (
  <span
    title="A typed name, not checked"
    className="inline-flex items-center gap-1 rounded-chip border border-dashed border-line-strong px-[5px] py-px text-meta text-prose"
  >
    <Icon name="userGuest" size={12} />
    Guest · name not checked
  </span>
);

const BrowserCode = ({ code }: { readonly code: string }): ReactElement => (
  <span
    title="Which browser the guest used. Two guests with one name differ here."
    className="font-mono text-meta text-dim"
  >
    browser {code}
  </span>
);

export const AuthorLine = ({ mark }: { readonly mark: ArtifactMark }): ReactElement => {
  if (isGuest(mark)) {
    return (
      <span className="col-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
        <span className="break-words text-prose">{mark.authorName}</span>
        <GuestTag />
        {mark.browserCode === null ? null : <BrowserCode code={mark.browserCode} />}
      </span>
    );
  }
  return (
    <span className="col-start-2 flex items-start gap-1.5 text-small break-all text-prose">
      <Icon name="shield" size={12} className="mt-[3px] text-dim" />
      <span className="sr-only">Verified email: </span>
      {mark.authorEmail}
    </span>
  );
};
