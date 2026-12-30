import type { ReactElement } from 'react';

import { useRules } from '../api/queries';
import { callPurposeOf } from '../logic/haikuPurpose';
import { HaikuPurposeSwitch } from './HaikuPurposeSwitch';
import { NamingView } from './NamingView';
import type { ViewProps } from './pageParts';
import { PickerView } from './PickerView';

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
