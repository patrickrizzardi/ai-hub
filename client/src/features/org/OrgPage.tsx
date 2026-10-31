import type { ReactElement } from 'react';
import { useRef } from 'react';
import { useSearchParams } from 'react-router';

import type { View } from '@/components/canvas/Canvas';

import { DesignView } from './design/DesignView';
import { LiveViews } from './LiveViews';
import type { OrgView } from './OrgHeader';
import { orgViews } from './OrgHeader';

/**
 * The Org chart page: Design, Running and States views over one canvas. The view is kept in the
 * address (?view=running), so Back, Forward and a link change it, and each view's camera is kept
 * while the page is open, so switching away and back finds the chart where it was.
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
  return view === 'design' ? (
    <DesignView view={view} {...props} />
  ) : (
    <LiveViews view={view} {...props} />
  );
};
