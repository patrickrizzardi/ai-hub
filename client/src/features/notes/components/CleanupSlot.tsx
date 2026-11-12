import type { ReactElement } from 'react';

import type { BudgetRow } from '../api/types';

/**
 * Where card #239 puts "Start a cleanup session" (and, once one runs, "Cleanup session running ·
 * Open"): in the over-budget banner and on each over row of the Budget tab. It draws nothing until
 * that card lands, so there is no button that does nothing.
 */
export const CleanupSlot = (_props: { readonly row: BudgetRow }): ReactElement | null => null;
