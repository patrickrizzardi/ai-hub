import type { ReactElement } from 'react';

import { useRules } from '../api/queries';
import { callPurposeOf } from '../logic/haikuPurpose';
import { HaikuPurposeSwitch } from './HaikuPurposeSwitch';
import { NamingView } from './NamingView';
import type { ViewProps } from './pageParts';
import { PickerView } from './PickerView';

/*
 * The Rules and picker tab: a "Haiku calls for" switch over the view of one purpose of call, the
 * relevance picker (PickerView.tsx, the tab as it began) or session naming (NamingView.tsx). The
 * choice is in the address (?purpose=naming). Both purposes are read for the switch's counts; the
 * chosen one's answer is the view's.
 */
export const RulesView = (props: ViewProps): ReactElement => {
  const { address, timeZone } = props;
  const { range, purpose } = address;
  const picker = useRules(range, timeZone, callPurposeOf.picker);
  const naming = useRules(range, timeZone, callPurposeOf.naming);
  return (
    <>
      <HaikuPurposeSwitch
        purpose={purpose}
        onPurposeChange={(next) => address.set({ purpose: next === 'picker' ? null : next })}
        counts={{ picker: picker.data?.panel.calls, naming: naming.data?.panel.calls }}
      />
      {purpose === 'naming' ? (
        <NamingView {...props} answer={naming} />
      ) : (
        <PickerView {...props} answer={picker} />
      )}
    </>
  );
};
