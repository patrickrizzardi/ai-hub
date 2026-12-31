import type { ReactElement } from 'react';

import { SheetRow } from '@/components/ui/SheetRow';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import type { SessionView } from '@shared/validation/Session';

import { useAgentControl } from '../api/agentControls';
import { useControlNames } from '../api/useControlNames';
import { KillGlyph, PauseGlyph, PlayGlyph, StopGlyph } from '../../pauseAll/components/glyphs';
import { useAgentVerbDialog } from './AgentVerbDialog';
import { verbPlanOf } from './AgentVerbs';

interface VerbRowProps {
  readonly session: SessionView;
  readonly active: boolean;
}

export const HoldVerbRows = ({ session, active }: VerbRowProps): ReactElement | null => {
  const pause = useAgentControl('pause');
  const resume = useAgentControl('resume');
  const dialog = useAgentVerbDialog();
  const names = useControlNames();
  const plan = verbPlanOf(session, active);
  if (plan === 'none') return null;
  const who = session.agentId === null ? 'this agent' : names.agentLabel(session.agentId);
  const failure = pause.error ?? resume.error;
  return (
    <>
      {plan === 'held' ? (
        <Tooltip
          content={
            session.hold?.stopped === true
              ? 'Delivers what waits, in order; it carries on, told it was stopped mid-step.'
              : 'Delivers what waits, in order; it carries on.'
          }
        >
          <SheetRow
            icon={<PlayGlyph size={12} />}
            label="Resume"
            aria-disabled={resume.isPending || undefined}
            onClick={() => resume.mutate({ sessionId: session.id })}
          />
        </Tooltip>
      ) : null}
      {plan === 'pausing' ? (
        <>
          <SheetRow
            icon={<Spinner size={14} tone="warn" label="Pausing" />}
            label="Pausing…"
            aria-disabled
          />
          <Tooltip content="Cuts the running tool call short and holds now. Opens the Stop list first.">
            <SheetRow
              tone="warn"
              icon={<StopGlyph size={12} />}
              label="Stop now"
              onClick={() => dialog.open('stop', session.id)}
            />
          </Tooltip>
        </>
      ) : null}
      {plan === 'running' || plan === 'idle' ? (
        <Tooltip content={`Finishes the running tool call, then holds ${who}. Nothing is lost.`}>
          <SheetRow
            icon={<PauseGlyph size={12} />}
            label="Pause"
            aria-disabled={pause.isPending || undefined}
            onClick={() => pause.mutate({ sessionId: session.id })}
          />
        </Tooltip>
      ) : null}
      {failure === null ? null : (
        <p role="alert" className="m-0 border-t border-line px-4 py-2 text-small text-crit">
          {failure.message}
        </p>
      )}
      {dialog.dialog}
    </>
  );
};

export const KillVerbRow = ({ session, active }: VerbRowProps): ReactElement | null => {
  const dialog = useAgentVerbDialog();
  const names = useControlNames();
  const plan = verbPlanOf(session, active);
  if (plan === 'none') return null;
  const who = session.agentId === null ? 'this agent' : names.agentLabel(session.agentId);
  const idle = plan === 'idle';
  return (
    <>
      <Tooltip
        content={
          idle
            ? 'Nothing running to kill'
            : `Drops ${who}’s step and unread messages. Asks you to confirm.`
        }
      >
        <SheetRow
          tone="crit"
          icon={<KillGlyph size={12} />}
          label="Kill"
          aria-disabled={idle || undefined}
          onClick={idle ? undefined : () => dialog.open('kill', session.id)}
        />
      </Tooltip>
      {dialog.dialog}
    </>
  );
};
