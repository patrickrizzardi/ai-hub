import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { describeFailure } from '@/lib/failure';

/**
 * The notice over the list when a re-read of the notes failed but the page still holds the notes
 * of the last read (a failed first read is the list's own error view): the list stays, so an open
 * panel and its draft stay too. Nothing when the last read worked.
 */
export const RefreshFailed = ({ read }: { readonly read: UseQueryResult }): ReactElement | null =>
  read.isError && read.data !== undefined ? (
    <div className="px-[18px] py-3">
      <Banner tone="crit" role="alert">
        <b>Couldn’t refresh notes.</b> {describeFailure(read.error).message} The list below is the
        last one the hub sent.{' '}
        <Button variant="ghost" size="sm" onClick={() => void read.refetch()}>
          Try again
        </Button>
      </Banner>
    </div>
  ) : null;
