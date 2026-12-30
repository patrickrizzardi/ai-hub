import type { ReactElement } from 'react';

import { Spinner } from './Spinner';

interface PageLoadingProps {
  readonly label: string;
}

export const PageLoading = ({ label }: PageLoadingProps): ReactElement => (
  <Spinner className="m-auto" label={label} />
);
