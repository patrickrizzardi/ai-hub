import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';

/** Stands where a tab of the Notes page has no content yet; the Budget tab and the explainer replace it. */
export const SectionPlaceholder = ({ title }: { readonly title: string }): ReactElement => (
  <EmptyState title={title} description="This tab is not built yet." className="flex-1" />
);
