import type { ReactElement } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { MergeApproval } from '@shared/validation/Project';
import type { PullRow } from '@shared/validation/PullList';

import type { HubChipKind } from './prStatusModel';
import { ciMarkOf, hubChipOf, proofMarkOf } from './prStatusModel';

interface HubChipLook {
  readonly word: string;
  readonly icon: IconName;
  readonly tone: string;
  readonly tip: string;
}

const okTone = 'border-ok-edge bg-ok-soft font-semibold text-ok';
const warnTone = 'border-warn-hair bg-warn-wash font-semibold text-warn';
const critTone =
  'border-crit-edge bg-[linear-gradient(var(--color-crit-wash),var(--color-crit-wash)),var(--color-surface-2)] font-semibold text-crit';
const waitTone = 'border-line-strong bg-surface-3 font-medium text-dim';

const hubChipLooks: Record<HubChipKind, HubChipLook> = {
  merging: {
    word: 'Merging',
    icon: 'checkCircle',
    tone: okTone,
    tip: 'Every input is green (CI, proof, verdict), so the hub is merging it now.',
  },
  needsYou: {
    word: 'Needs you',
    icon: 'door',
    tone: warnTone,
    tip: 'A one-way door. CI passed; it waits for your approval in the Inbox.',
  },
  mergesAfterCi: {
    word: 'Merges after CI',
    icon: 'clock',
    tone: waitTone,
    tip: 'The verdict lets it merge. The hub merges it once CI passes.',
  },
  heldCi: {
    word: 'Held · CI failed',
    icon: 'crossCircle',
    tone: critTone,
    tip: 'CI failed, so the hub won’t merge it. A new push re-runs CI.',
  },
  heldProof: {
    word: 'Held · no proof',
    icon: 'crossCircle',
    tone: critTone,
    tip: 'Proof is missing on this head, so the hub holds the merge.',
  },
  heldRefused: {
    word: 'Held · GitHub refused',
    icon: 'crossCircle',
    tone: critTone,
    tip: 'GitHub refused the merge call at this head. A new push makes the hub try again.',
  },
  draft: {
    word: 'Draft · won’t merge',
    icon: 'pauseCircle',
    tone: waitTone,
    tip: 'The hub never merges a draft. CI and proof still show green or red, so you can see whether it is ready to come out of draft.',
  },
  waitsNotReady: {
    word: 'Waits · project not ready',
    icon: 'pauseCircle',
    tone: waitTone,
    tip: 'The project lacks what auto-merge needs (its verification manifest). Nothing is asked of you.',
  },
  judgingPush: {
    word: 'Judging new push',
    icon: 'clock',
    tone: waitTone,
    tip: 'A push after the last verdict. The hub is judging the new head.',
  },
  notJudged: {
    word: 'Not judged yet',
    icon: 'clock',
    tone: waitTone,
    tip: 'No verdict is stored for this head yet.',
  },
};

const alwaysAskTip =
  'This project’s merge setting is always ask: every PR waits for your approval.';

const tipOf = (
  kind: HubChipKind,
  look: HubChipLook,
  pull: PullRow,
  merge: MergeApproval | null,
): string => {
  if (kind === 'heldRefused' && pull.holdReason !== null) {
    return `${look.tip} GitHub said: ${pull.holdReason}`;
  }
  return kind === 'needsYou' && merge === 'always' ? alwaysAskTip : look.tip;
};

export const HubChip = ({
  pull,
  merge,
}: {
  readonly pull: PullRow;
  readonly merge: MergeApproval | null;
}): ReactElement | null => {
  const kind = hubChipOf(pull, merge);
  if (kind === null) {
    return null;
  }
  const look = hubChipLooks[kind];
  const tip = tipOf(kind, look, pull, merge);
  return (
    <span
      title={tip}
      className={cx(
        'inline-flex h-6 items-center gap-[5px] rounded-chip border px-[7px] text-small whitespace-nowrap',
        look.tone,
      )}
    >
      <Icon name={look.icon} size={13} />
      {look.word}
    </span>
  );
};

const githubStates: Record<PullRow['state'], { word: string; icon: IconName }> = {
  open: { word: 'Open', icon: 'prOpen' },
  merged: { word: 'Merged', icon: 'prMerged' },
  closed: { word: 'Closed', icon: 'prClosed' },
};

export const GithubState = ({ pull }: { readonly pull: PullRow }): ReactElement => {
  const look =
    pull.draft && pull.state === 'open'
      ? { word: 'Draft', icon: 'prDraft' as const }
      : githubStates[pull.state];
  return (
    <span
      title={`GitHub: ${look.word}`}
      className="inline-flex items-center gap-1 text-small whitespace-nowrap text-prose"
    >
      <Icon name={look.icon} size={13} />
      {look.word}
    </span>
  );
};

const markTone = { pass: 'text-ok', fail: 'text-crit', plain: 'text-prose' } as const;

const markClass = 'inline-flex items-center gap-1 text-small whitespace-nowrap';

export const CiMark = ({ pull }: { readonly pull: PullRow }): ReactElement => {
  const mark = ciMarkOf(pull);
  const look = {
    pass: { icon: 'checkCircle', tone: markTone.pass },
    fail: { icon: 'crossCircle', tone: markTone.fail },
    run: { icon: 'clock', tone: markTone.plain },
    none: { icon: 'clock', tone: markTone.plain },
  } as const;
  return (
    <span title={mark.title} className={cx(markClass, look[mark.tone].tone)}>
      <Icon name={look[mark.tone].icon} size={13} />
      <span className="font-mono">{mark.label}</span>
    </span>
  );
};

export const ProofMark = ({ pull }: { readonly pull: PullRow }): ReactElement => {
  const mark = proofMarkOf(pull);
  const look = {
    pass: { icon: 'checkCircle', tone: markTone.pass },
    miss: { icon: 'crossCircle', tone: markTone.fail },
    na: { icon: 'minusCircle', tone: markTone.plain },
    pending: { icon: 'clock', tone: markTone.plain },
  } as const;
  return (
    <span title={mark.title} className={cx(markClass, look[mark.tone].tone)}>
      <Icon name={look[mark.tone].icon} size={13} />
      <span className="font-mono">{mark.label}</span>
    </span>
  );
};

export type GithubLinkLook = 'short' | 'long' | 'icon';

const linkLabels: Record<GithubLinkLook, string> = {
  short: 'GitHub',
  long: 'View in GitHub',
  icon: '',
};

export const GithubLink = ({
  pull,
  look,
  className,
  rowReach = false,
}: {
  readonly pull: PullRow;
  readonly look: GithubLinkLook;
  readonly className?: string;
  readonly rowReach?: boolean;
}): ReactElement => (
  <a
    href={pull.htmlUrl}
    target="_blank"
    rel="noreferrer noopener"
    title={look === 'icon' ? 'View in GitHub' : `Opens #${pull.number} on GitHub in a new tab`}
    aria-label={look === 'long' ? undefined : `View #${pull.number} in GitHub`}
    tabIndex={rowReach ? -1 : undefined}
    {...(rowReach ? { 'data-menu-row-reach': true } : {})}
    className={cx(
      'inline-flex min-h-6 items-center gap-1 text-label whitespace-nowrap text-acc no-underline hover:underline hover:decoration-acc-dash focus-visible:rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc',
      className,
    )}
  >
    {linkLabels[look]}
    <Icon name="external" size={12} />
  </a>
);
