import type { UsagePicker } from '@shared/validation/UsagePicker';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { buttonClasses } from '@/components/ui/Button';

import type { ApiError } from '../../library/api/http';
import { useSettings } from '../../settings/api/queries';
import {
  namingAbout,
  namingNoneLine,
  namingOnHint,
  namingSettingName,
} from '../logic/haikuPurpose';
import { TabStatus } from './pageParts';
import type { ViewProps } from './pageParts';
import { RulesScope, RulesTiles, RulesToolbar } from './RulesFigures';
import { PickerPanels } from './RulesPanels';
import { Hint, Section, panel } from './TabSide';
import { AsideSlot } from './UsageFrame';

const NamingEmpty = ({
  range,
  namingOn,
}: {
  readonly range: UsagePicker['range']['name'];
  readonly namingOn: boolean | null;
}): ReactElement => {
  const hint = namingOnHint(namingOn);
  return (
    <div className="grid justify-items-center gap-3 px-[18px] py-10 text-center text-ui leading-normal text-dim max-[700px]:px-3.5">
      <span>{namingNoneLine(range, namingOn)}</span>
      {hint === null ? null : <span>{hint}</span>}
      {namingOn === false ? (
        <span>
          Turn on <b className="font-medium text-fg">{namingSettingName}</b>; each session you start
          then costs one Haiku call.
        </span>
      ) : null}
      {namingOn === false ? (
        <Link to="/settings/limits" className={buttonClasses('secondary', 'sm')}>
          Open Settings › Sessions
        </Link>
      ) : null}
    </div>
  );
};

export const NamingView = ({
  address,
  place,
  timeZone,
  answer,
}: ViewProps & {
  readonly answer: UseQueryResult<UsagePicker, ApiError | Error>;
}): ReactElement => {
  const settings = useSettings();
  const { data } = answer;
  const namingOn = settings.data === undefined ? null : settings.data.autoNameSessions.value;
  const calls = data === undefined ? 0 : data.panel.calls;
  return (
    <>
      <RulesScope
        data={data}
        timeZone={timeZone}
        about="Naming calls belong to you, not to one Claude account."
      >
        {namingOn === false && calls > 0 ? (
          <>
            {' '}
            <b className="font-medium text-fg">Naming is off now;</b> these are the calls made while
            it was on.
          </>
        ) : null}
      </RulesScope>
      {data === undefined || calls === 0 ? null : (
        <RulesTiles purpose="naming" data={data} timeZone={timeZone} />
      )}
      <RulesToolbar address={address} place={place} />
      <TabStatus what="session naming" place={place} answer={answer} />
      {data !== undefined && calls === 0 ? (
        <NamingEmpty range={data.range.name} namingOn={namingOn} />
      ) : null}
      {data !== undefined && calls > 0 ? (
        <PickerPanels purpose="naming" data={data} timeZone={timeZone} />
      ) : null}
      <AsideSlot label="Where the figures come from" detailOpen={false}>
        <div className={panel}>
          <Section title="Where these figures come from">
            {namingAbout(namingOn).map((text) => (
              <Hint key={text}>{text}</Hint>
            ))}
          </Section>
        </div>
      </AsideSlot>
    </>
  );
};
