import type { ReactElement } from 'react';
import { useRef } from 'react';
import { useSearchParams } from 'react-router';

import type { View } from '@/components/canvas/Canvas';

import { DesignView } from './design/DesignView';
import type { OrgView } from './OrgHeader';
import { orgViews } from './OrgHeader';
import { RunningView } from './running/RunningView';
import { StatesView } from './running/StatesView';
import { VerifiersView } from './verifiers/VerifiersView';

/**
 * The Org chart page: Design and Running views over one canvas, the States key, and the org's
 * Verifiers list. The page opens on Design. The view is kept in the address (?view=running,
 * ?view=states, ?view=verifiers, nothing for Design), so Back, Forward and a link change it, and
 * each canvas view's camera is kept while the page is open, so switching away and back finds the
 * chart where it was.
 */
export const OrgPage = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  const raw = params.get('view');
  const view = orgViews.find((name) => name === raw) ?? 'design';
  const cameras = useRef<Partial<Record<OrgView, View>>>({});
  const props = {
    onViewChange: (next: OrgView): void => setParams(next === 'design' ? {} : { view: next }),
    savedView: cameras.current[view] ?? null,
    onSaveView: (camera: View): void => {
      cameras.current[view] = camera;
    },
  };
  if (view === 'running') {
    return <RunningView {...props} />;
  }
  if (view === 'verifiers') {
    return <VerifiersView onViewChange={props.onViewChange} />;
  }
  return view === 'states' ? (
    <StatesView onViewChange={props.onViewChange} />
  ) : (
    <DesignView view={view} {...props} />
  );
};
