import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { formatTokenDelta } from '@/lib/tokens';

import type { ItemKind, JoinPreview as Preview } from '../api/types';
import { useJoinPreview } from '../api/queries';

/** "+612 tokens each", or a note that the agents' figures differ or are not counted yet. */
const tokensLine = (preview: Preview): string => {
  if (!preview.agents.every(({ delta }) => delta.complete)) {
    return 'tokens not counted yet';
  }
  const figures = [...new Set(preview.agents.map(({ delta }) => delta.upFront + delta.onDemand))];
  const [only] = figures;
  return figures.length === 1 && only !== undefined
    ? `${formatTokenDelta(only)} tokens each`
    : 'tokens vary by agent';
};

const Sentence = ({
  preview,
  roleName,
  kind,
}: {
  readonly preview: Preview;
  readonly roleName: string;
  readonly kind: ItemKind;
}): ReactElement => {
  const count = preview.agents.length;
  if (count === 0) {
    return (
      <>
        Adding <b>{roleName}</b> would attach this {kind} to <b>no agents</b> yet
      </>
    );
  }
  return (
    <>
      Adding <b>{roleName}</b> would attach this {kind} to{' '}
      <b>
        {count} more agent{count === 1 ? '' : 's'}
      </b>{' '}
      · {tokensLine(preview)}
    </>
  );
};

/**
 * Shown after a role is picked for a rule or runbook and before it is added: how many agents it
 * would join the item to and what it adds to each. Adding still only changes the draft; the
 * editor's Save writes it.
 */
export const JoinPreview = ({
  roleId,
  roleName,
  kind,
  itemId,
  onConfirm,
  onCancel,
}: {
  readonly roleId: number;
  readonly roleName: string;
  readonly kind: ItemKind;
  readonly itemId: number | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactElement => {
  const preview = useJoinPreview(roleId, kind, itemId);
  const names = preview.data?.agents.map(({ agent }) => agent.name).join(', ') ?? '';
  return (
    <InlineNotice
      tone="warn"
      tip={
        names === ''
          ? 'No agent would get it through this role yet.'
          : `Shown before you add a role, so a change never quietly grows several agents’ prompts. Joins: ${names}.`
      }
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={!preview.isSuccess} onClick={onConfirm}>
            Add {roleName}
          </Button>
        </>
      }
    >
      {preview.isPending ? <Spinner size={14} label="Working out who it joins" /> : null}
      {preview.isError ? <span className="text-crit">{preview.error.message}</span> : null}
      {preview.isSuccess ? (
        <Sentence preview={preview.data} roleName={roleName} kind={kind} />
      ) : null}
    </InlineNotice>
  );
};
