import type { ComponentProps, ReactElement } from 'react';

import type { Section } from './NotesHeader';
import { BudgetTab } from './BudgetTab';
import { HowNotesWork } from './HowNotesWork';

/** What the Budget and How notes work tabs show under the page's title bar. */
export const SectionBody = ({
  section,
  ...budget
}: { readonly section: Section } & ComponentProps<typeof BudgetTab>): ReactElement =>
  section === 'budget' ? <BudgetTab {...budget} /> : <HowNotesWork />;
