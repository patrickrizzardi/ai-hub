import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { formatTokenDelta } from '@/lib/tokens';
import type { BulkChangeEntry } from '@shared/validation/BulkAgent';

import type { BulkPreview } from '../api/types';

const settingNames = { defaultModel: 'model', defaultEffort: 'effort' } as const;

/** One line of the review: + gained, − lost, ~ changed, with what kind of thing it is. */
const ChangeLine = ({ entry }: { readonly entry: BulkChangeEntry }): ReactElement => {
  if (entry.kind === 'setting') {
    return (
      <div className="grid grid-cols-[14px_56px_1fr] gap-2 font-mono text-label leading-normal text-acc-2">
        <span>~</span>
        <span className="text-faint">{settingNames[entry.field]}</span>
        <span>
          {entry.from} → {entry.to}
        </span>
      </div>
    );
  }
  const viaRole = entry.kind === 'rule' || entry.kind === 'runbook' ? entry.viaRole : null;
  let detail = '';
  if (viaRole !== null) {
    detail =
      entry.change === 'hand'
        ? ` attached by hand (already via ${viaRole.name})`
        : ` (via ${viaRole.name})`;
  }
  const tone = { gain: 'text-ok', lose: 'text-crit', hand: 'text-acc-2' }[entry.change];
  return (
    <div
      className={cx(
        'grid grid-cols-[14px_56px_1fr] gap-2 font-mono text-label leading-normal',
        tone,
      )}
    >
      <span>{{ gain: '+', lose: '−', hand: '~' }[entry.change]}</span>
      <span className="text-faint">{entry.kind}</span>
      <span>
        {entry.name}
        {detail}
      </span>
    </div>
  );
};

const deltaText = (delta: BulkPreview['agents'][number]['delta']): string => {
  const parts = [`${formatTokenDelta(delta.upFront)} tokens`];
  if (delta.onDemand !== 0) {
    parts.push(`${formatTokenDelta(delta.onDemand)} when triggered`);
  }
  return `${parts.join(' · ')}${delta.complete ? '' : ' or more'}`;
};

/**
 * "Review and save": what each selected agent gains, loses or changes, as the server's preview of
 * the staged request answers it, before anything is written. Save sends the same request, and it
 * is applied to every agent or to none.
 */
export const ReviewDialog = ({
  open,
  onOpenChange,
  count,
  preview,
  previewError,
  saving,
  saveError,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly count: number;
  readonly preview: BulkPreview | undefined;
  readonly previewError: string | null;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly onSave: () => void;
}): ReactElement => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title={`Save changes to ${count} agent${count === 1 ? '' : 's'}`}
    description="What each agent gains, loses or changes. Definitions are not touched."
    footer={
      <>
        <span
          className={cx('mr-auto text-label', saveError === null ? 'text-dim' : 'text-crit')}
          role={saveError === null ? undefined : 'alert'}
        >
          {saveError ?? 'All of it saves, or none of it does'}
        </span>
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Back
        </Button>
        <Button disabled={preview === undefined || saving} onClick={onSave}>
          {saving ? 'Saving…' : `Save to ${count} agent${count === 1 ? '' : 's'}`}
        </Button>
      </>
    }
  >
    {previewError === null ? null : (
      <p role="alert" className="m-0 text-ui text-crit">
        {previewError}
      </p>
    )}
    {preview === undefined && previewError === null ? (
      <Spinner label="Working out what changes" />
    ) : null}
    {preview?.agents.map(({ agent, changes, delta }) => (
      <section
        key={agent.id}
        aria-label={agent.name}
        className="grid gap-1 rounded-control bg-bg px-3 py-2.5"
      >
        <div className="mb-0.5 flex items-center justify-between text-body">
          <b className="font-medium">{agent.name}</b>
          <span className="font-mono text-small text-dim">{deltaText(delta)}</span>
        </div>
        {changes.length === 0 ? (
          <span className="text-label text-faint">No change: it already matches.</span>
        ) : (
          changes.map((entry, index) => <ChangeLine key={index} entry={entry} />)
        )}
      </section>
    ))}
  </Dialog>
);
