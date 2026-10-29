import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { formatTokenDelta } from '@/lib/tokens';

import type { Role } from '../api/types';
import { useDeleteImpact, useDeleteRole } from '../api/queries';

const names = (items: ReadonlyArray<{ name: string }>): string =>
  items.map((item) => item.name).join(', ');

/**
 * Deleting a role, in two steps: first what each agent would stop getting (computed by the server,
 * nothing written), then a confirm. The role leaves every agent, rule and runbook that has it.
 */
export const DeleteRoleDialog = ({
  role,
  onClose,
}: {
  readonly role: Role | null;
  readonly onClose: () => void;
}): ReactElement => {
  const [step, setStep] = useState<'impact' | 'confirm'>('impact');
  const impact = useDeleteImpact(role?.id ?? null);
  const deleteRole = useDeleteRole();
  const close = (): void => {
    setStep('impact');
    deleteRole.reset();
    onClose();
  };
  const name = role?.name ?? '';

  if (step === 'confirm') {
    return (
      <Dialog
        open={role !== null}
        onOpenChange={(open) => !open && close()}
        title={`Delete the ${name} role?`}
        description="This cannot be undone. Agents keep what they have by hand or through other roles."
        footer={
          <>
            {deleteRole.isError ? (
              <span role="alert" className="mr-auto text-small text-crit">
                {deleteRole.error.message}
              </span>
            ) : null}
            <Button variant="secondary" onClick={() => setStep('impact')}>
              Back
            </Button>
            <Button
              variant="danger"
              disabled={deleteRole.isPending}
              onClick={() => role !== null && deleteRole.mutate(role.id, { onSuccess: close })}
            >
              {deleteRole.isPending ? 'Deleting…' : `Delete ${name}`}
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
    );
  }

  const agents = impact.data?.agents ?? [];
  return (
    <Dialog
      open={role !== null}
      onOpenChange={(open) => !open && close()}
      title={`What deleting ${name} changes`}
      description="What each agent would stop getting. Nothing is deleted yet."
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" disabled={!impact.isSuccess} onClick={() => setStep('confirm')}>
            Continue
          </Button>
        </>
      }
    >
      {impact.isPending ? <Spinner label="Working out what changes" /> : null}
      {impact.isError ? (
        <p role="alert" className="m-0 text-ui text-crit">
          {impact.error.message}
        </p>
      ) : null}
      {impact.isSuccess && agents.length === 0 ? (
        <p className="m-0 text-ui text-dim">
          No agent loses anything: none gets an item only through {name}.
        </p>
      ) : null}
      {agents.map(({ agent, lostRules, lostRunbooks, delta }) => (
        <section
          key={agent.id}
          aria-label={agent.name}
          className="grid gap-1 rounded-control bg-bg px-3 py-2.5"
        >
          <div className="flex items-center justify-between text-body">
            <b className="font-medium">{agent.name}</b>
            <span className="font-mono text-small text-dim">
              {formatTokenDelta(delta.upFront)} tokens{delta.complete ? '' : ' or more'}
            </span>
          </div>
          {lostRules.length > 0 ? (
            <p className="m-0 font-mono text-label leading-normal text-crit">
              − rules: {names(lostRules)}
            </p>
          ) : null}
          {lostRunbooks.length > 0 ? (
            <p className="m-0 font-mono text-label leading-normal text-crit">
              − runbooks: {names(lostRunbooks)}
            </p>
          ) : null}
        </section>
      ))}
    </Dialog>
  );
};
