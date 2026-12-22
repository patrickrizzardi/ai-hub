import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

interface PublishNowProps {
  readonly publishing: boolean;
  readonly onPublish: () => void;
  readonly label?: string;
  readonly describedBy?: string;
}

export const PublishNow = ({
  publishing,
  onPublish,
  label = 'Publish now',
  describedBy,
}: PublishNowProps): ReactElement => (
  <Button
    variant="secondary"
    size="sm"
    aria-disabled={publishing}
    aria-describedby={describedBy}
    title="Write the link's page again now, with the latest frames and your marks"
    onClick={() => {
      if (!publishing) onPublish();
    }}
    className="max-sm:min-h-11 max-sm:w-full"
  >
    {publishing ? <Spinner size={12} label="Publishing" /> : <Icon name="publish" size={14} />}
    {publishing ? 'Publishing…' : label}
  </Button>
);
