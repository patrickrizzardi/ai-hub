import type { ReactElement } from 'react';
import { useState } from 'react';

import { KillDialog } from './KillDialog';
import { StopDialog } from './StopDialog';

type OpenDialog = { readonly verb: 'stop' | 'kill'; readonly sessionId: string } | null;

/**
 * The Stop or Kill dialog of one agent, opened by a button anywhere. The dialog is rendered by the
 * caller, outside any row it was opened from: a portal's events bubble to its React parent, so inside a
 * list row a click in the dialog would select the row.
 */
export const useAgentVerbDialog = (): {
  readonly open: (verb: 'stop' | 'kill', sessionId: string) => void;
  readonly dialog: ReactElement | null;
} => {
  const [shown, setShown] = useState<OpenDialog>(null);
  const close = (open: boolean): void => {
    if (!open) setShown(null);
  };
  const dialogFor = (current: NonNullable<OpenDialog>): ReactElement => {
    const scope = { kind: 'agent', sessionId: current.sessionId } as const;
    const Dialog = current.verb === 'stop' ? StopDialog : KillDialog;
    return <Dialog key={current.sessionId} scope={scope} open onOpenChange={close} />;
  };
  return {
    open: (verb, sessionId) => setShown({ verb, sessionId }),
    dialog: shown === null ? null : dialogFor(shown),
  };
};
