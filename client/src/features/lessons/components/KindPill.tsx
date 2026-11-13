import type { HubSuggestionKind } from '@shared/validation/HubSuggestion';
import { hubSuggestionKindLabels } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';

import type { Look } from './Atoms';
import { Pill } from './Atoms';

/* What kind of change a hub suggestion asks for, as the Lessons page's pills draw a status. */

const colours: Record<HubSuggestionKind, Pick<Look, 'colour' | 'dim'>> = {
  tool: { colour: 'var(--color-st-queued)' },
  toolDescription: { colour: 'var(--color-st-needs-review)' },
  feature: { colour: 'var(--color-st-done)' },
  fix: { colour: 'var(--color-crit)' },
  other: { colour: 'var(--color-st-cancelled)', dim: true },
};

export const KindPill = ({ kind }: { readonly kind: HubSuggestionKind }): ReactElement => (
  <Pill look={{ label: hubSuggestionKindLabels[kind], ...colours[kind] }} />
);
