import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import { clockOf } from '../logic/pullListModel';
import type { SyncCue } from './prStatusModel';

type CueOf<Kind extends SyncCue['kind']> = Extract<SyncCue, { kind: Kind }>;

const freshTip = (cue: CueOf<'fresh'>): string => `Last sync with GitHub at ${clockOf(cue.at)}.`;

const STALE_TIP =
  'Changes reach the hub by GitHub webhook within seconds, and the hub checks GitHub every 5 min. Nothing has synced for over 15 min.';

const failingTip = (cue: CueOf<'failing'>): string =>
  `The hub’s last good sync with GitHub was ${cue.at === null ? 'never' : `at ${clockOf(cue.at)}`}; it keeps retrying.`;

const tipOf = (cue: Exclude<SyncCue, { kind: 'none' }>): string => {
  if (cue.kind === 'fresh') {
    return freshTip(cue);
  }
  return cue.kind === 'stale' ? STALE_TIP : failingTip(cue);
};

const failingWords = (cue: CueOf<'failing'>): string =>
  cue.at === null ? 'sync failing' : `last synced ${clockOf(cue.at)}`;

export const SyncText = ({ cue }: { readonly cue: SyncCue }): ReactElement | null => {
  if (cue.kind === 'none') {
    return null;
  }
  const tip = tipOf(cue);
  return (
    <span
      title={tip}
      className="inline-flex items-center gap-1.5 font-mono text-small whitespace-nowrap text-dim"
    >
      {cue.kind === 'stale' ? <Icon name="clock" size={13} className="text-warn" /> : null}
      {cue.kind === 'failing' ? <Icon name="warn" size={14} className="text-warn" /> : null}
      {cue.kind === 'fresh' ? `synced ${clockOf(cue.at)}` : null}
      {cue.kind === 'stale' ? `last synced ${cue.minutes} min ago` : null}
      {cue.kind === 'failing' ? failingWords(cue) : null}
    </span>
  );
};

export const SyncFailingNote = ({ cue }: { readonly cue: SyncCue }): ReactElement | null =>
  cue.kind === 'failing' ? (
    <div
      role="status"
      className="flex items-start gap-2 border-b border-line px-3 py-[9px] text-label leading-[1.45] text-prose"
    >
      <Icon name="warn" size={14} className="mt-px text-warn" />
      <span>
        <b className="font-semibold text-fg">Can’t reach GitHub, showing last known state.</b> The
        hub keeps retrying by itself.
        {cue.at === null ? '' : ` The rows below are as of ${clockOf(cue.at)}.`}
      </span>
    </div>
  ) : null;
