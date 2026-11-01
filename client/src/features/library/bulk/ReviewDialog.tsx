import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { formatTokenDelta } from '@/lib/tokens';
import type { BulkChangeEntry } from '@shared/validation/BulkAgent';

import type { BulkItemRolesReview, BulkPreview, ItemKind } from '../api/types';

const settingNames = { defaultModel: 'model', defaultEffort: 'effort' } as const;

/** A tool as the review names it: its label, then the CLI name when the label differs. */
const toolText = (name: string, labels: ReadonlyMap<string, string>): string => {
  const label = labels.get(name);
  return label === undefined || label === name ? name : `${label} (${name})`;
};

/** One line of the review: + gained, − lost, ~ changed, with what kind of thing it is. */
const ChangeLine = ({
  entry,
  toolLabels,
}: {
  readonly entry: BulkChangeEntry;
  /** Each tool's friendly label by CLI name, from the tool catalog. */
  readonly toolLabels: ReadonlyMap<string, string>;
}): ReactElement => {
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
        {entry.kind === 'tool' ? toolText(entry.name, toolLabels) : entry.name}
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

/** The review dialogs' foot: the all-or-nothing note (or the save's failure), Back and Save. */
const ReviewFooter = ({
  saveError,
  saving,
  canSave,
  saveLabel,
  onBack,
  onSave,
}: {
  readonly saveError: string | null;
  readonly saving: boolean;
  readonly canSave: boolean;
  readonly saveLabel: string;
  readonly onBack: () => void;
  readonly onSave: () => void;
}): ReactElement => (
  <>
    <span
      className={cx('mr-auto text-label', saveError === null ? 'text-dim' : 'text-crit')}
      role={saveError === null ? undefined : 'alert'}
    >
      {saveError ?? 'All of it saves, or none of it does'}
    </span>
    <Button variant="secondary" onClick={onBack}>
      Back
    </Button>
    <Button disabled={!canSave || saving} onClick={onSave}>
      {saving ? 'Saving…' : saveLabel}
    </Button>
  </>
);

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
  toolLabels,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly count: number;
  readonly toolLabels: ReadonlyMap<string, string>;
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
      <ReviewFooter
        saveError={saveError}
        saving={saving}
        canSave={preview !== undefined}
        saveLabel={`Save to ${count} agent${count === 1 ? '' : 's'}`}
        onBack={() => onOpenChange(false)}
        onSave={onSave}
      />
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
          changes.map((entry, index) => (
            <ChangeLine key={index} entry={entry} toolLabels={toolLabels} />
          ))
        )}
      </section>
    ))}
  </Dialog>
);

type ItemReview = BulkItemRolesReview['items'][number];

/** "joins 2 agents · +40 tokens" for one role change, from the agents it moves. */
const movedText = (change: ItemReview['changes'][number]): string => {
  const count = change.agents.length;
  if (count === 0) {
    return change.change === 'gain' ? 'joins no agent yet' : 'leaves no agent';
  }
  const upFront = change.agents.reduce((sum, { delta }) => sum + delta.upFront, 0);
  const onDemand = change.agents.reduce((sum, { delta }) => sum + delta.onDemand, 0);
  const parts = [
    `${change.change === 'gain' ? 'joins' : 'leaves'} ${count} agent${count === 1 ? '' : 's'}`,
    `${formatTokenDelta(upFront)} tokens`,
  ];
  if (onDemand !== 0) {
    parts.push(`${formatTokenDelta(onDemand)} when triggered`);
  }
  const complete = change.agents.every(({ delta }) => delta.complete);
  return `${parts.join(' · ')}${complete ? '' : ' or more'}`;
};

/**
 * "Review and save" for a roles-only bulk edit of rules or runbooks: per selected item, each role it
 * gains or loses, how many agents that joins it to or takes it from, and the tokens that moves.
 * Content, trigger, name and description are not touched.
 */
export const ItemRolesReviewDialog = ({
  open,
  onOpenChange,
  kind,
  count,
  preview,
  previewError,
  saving,
  saveError,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kind: ItemKind;
  readonly count: number;
  readonly preview: BulkItemRolesReview | undefined;
  readonly previewError: string | null;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly onSave: () => void;
}): ReactElement => {
  const noun = `${kind}${count === 1 ? '' : 's'}`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Save roles to ${count} ${noun}`}
      description={`The roles each ${kind} gains or loses, and which agents that joins to it. Nothing else about a ${kind} is touched.`}
      footer={
        <ReviewFooter
          saveError={saveError}
          saving={saving}
          canSave={preview !== undefined}
          saveLabel={`Save to ${count} ${noun}`}
          onBack={() => onOpenChange(false)}
          onSave={onSave}
        />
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
      {preview?.items.map(({ item, changes }) => (
        <section
          key={item.id}
          aria-label={item.name}
          className="grid gap-1 rounded-control bg-bg px-3 py-2.5"
        >
          <b className="mb-0.5 text-body font-medium">{item.name}</b>
          {changes.length === 0 ? (
            <span className="text-label text-faint">No change: it already matches.</span>
          ) : (
            changes.map((change) => (
              <div
                key={`${change.change}:${change.role.id}`}
                className={cx(
                  'grid grid-cols-[14px_56px_1fr] gap-2 font-mono text-label leading-normal',
                  change.change === 'gain' ? 'text-ok' : 'text-crit',
                )}
              >
                <span>{change.change === 'gain' ? '+' : '−'}</span>
                <span className="text-faint">role</span>
                <span>
                  {change.role.name} · {movedText(change)}
                </span>
              </div>
            ))
          )}
        </section>
      ))}
    </Dialog>
  );
};
