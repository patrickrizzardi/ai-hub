import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { describeFailure } from '@/lib/failure';
import { useDeleteJob } from '../api/queries';

/** The delete confirmation (docs/mockups frame 12). Deleting the job leaves its runs in History. */
export const DeleteJobDialog = ({
  job,
  open,
  onOpenChange,
  onDeleted,
}: {
  readonly job: ScheduledJobView;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
}): ReactElement => {
  const remove = useDeleteJob();
  const [failure, setFailure] = useState<string | null>(null);
  const { runs } = job.counts;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete “${job.name}”?`}
      description={`No more runs are made. ${
        runs === 0
          ? 'It has no runs yet.'
          : `Its ${runs} ${runs === 1 ? 'run stays' : 'runs stay'} in History and ${runs === 1 ? 'its session stays' : 'their sessions stay'}.`
      }`}
      busy={remove.isPending}
      notice={failure === null ? undefined : <span role="alert">{failure}</span>}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="danger-solid"
            aria-disabled={remove.isPending || undefined}
            onClick={() => {
              setFailure(null);
              remove.mutate(job.id, {
                onSuccess: () => {
                  onOpenChange(false);
                  onDeleted();
                },
                onError: (error) => setFailure(describeFailure(error).message),
              });
            }}
          >
            Delete job
          </Button>
        </>
      }
    >
      <p className="m-0 text-ui text-prose">{job.name}</p>
    </Dialog>
  );
};
