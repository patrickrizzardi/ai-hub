import type { ReactElement } from 'react';

import { tabLabel } from '../logic/tabs';
import { Note } from './Notes';
import type { ViewProps } from './pageParts';

/*
 * A tab whose part of the page is not built yet: the strip is complete and the tab says so, rather
 * than being a dead end. Each tab loses this line when its own part lands (UsagePage.tsx picks the view).
 */

export const UnbuiltView = ({ address }: ViewProps): ReactElement => (
  <Note>{`${tabLabel(address.tab)} is not built yet. It is coming in a later part of this page.`}</Note>
);
