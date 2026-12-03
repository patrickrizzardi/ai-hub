import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/Button';

import type { McpDraft } from '../logic/mcpDraft';
import type { OauthErrors, SignInAddress } from '../logic/oauthErrors';
import { OptionalMark } from './OptionalMark';
import { TextField } from './McpServerFields';

/** What the closed toggle says is inside, and which of it is set: "token path set". */
const summaryOf = (draft: McpDraft): string => {
  const tokenPath = draft.tokenPath.trim() !== '';
  const registration = draft.registrationUrl.trim() !== '';
  if (tokenPath && registration) {
    return 'token path, registration URL set';
  }
  if (tokenPath) {
    return 'token path set';
  }
  return registration ? 'registration URL set' : 'token path, registration URL';
};

/**
 * Token path and Registration URL, behind an "Advanced" toggle: few providers need either. It starts
 * closed, and open when the draft holds a value in either (a saved setting is never hidden), and
 * always open while a Registration URL is filled (it is how a client ID becomes optional).
 */
export const McpAdvancedFields = ({
  draft,
  errors,
  onChange,
  onBlurAddress,
}: {
  readonly draft: McpDraft;
  readonly errors: OauthErrors;
  readonly onChange: (change: Partial<McpDraft>) => void;
  readonly onBlurAddress: (which: SignInAddress) => void;
}): ReactElement => {
  const [opened, setOpened] = useState(
    () => draft.tokenPath !== '' || draft.registrationUrl !== '',
  );
  // always open while a Registration URL is filled: it is what makes the client ID optional
  const open = opened || draft.registrationUrl.trim() !== '';
  const panelId = useId();
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="w-fit pl-1.5 max-sm:min-h-11"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpened(!open)}
      >
        <span aria-hidden="true" className="w-2.5 text-[10px] leading-none">
          {open ? '▼' : '▶'}
        </span>
        <span>
          Advanced <span className="font-normal">· {summaryOf(draft)}</span>
        </span>
      </Button>
      {open ? (
        <div id={panelId} className="grid gap-3">
          <TextField
            label={
              <>
                Token path <OptionalMark />
              </>
            }
            value={draft.tokenPath}
            onChange={(tokenPath) => onChange({ tokenPath })}
            error={errors.tokenPath}
            placeholder=""
            narrow
            hint="Where the tokens sit in the provider’s token reply, as a dotted path. Leave it empty when they are at the top level, as with most providers. Slack needs authed_user."
          />
          <TextField
            label={
              <>
                Registration URL <OptionalMark />
              </>
            }
            value={draft.registrationUrl}
            onChange={(registrationUrl) => onChange({ registrationUrl })}
            onBlur={() => onBlurAddress('registrationUrl')}
            error={errors.registrationUrl}
            placeholder=""
            hint="Where the hub registers itself as a client, for a server that publishes no OAuth details. Leave it empty when discovery found them or you entered a client ID."
          />
        </div>
      ) : null}
    </>
  );
};
